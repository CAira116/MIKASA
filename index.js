'use strict';

require('dotenv').config();

// ═══════════════════════════════════════
//  多 API 支持 — 改 .env 就能切换
// ═══════════════════════════════════════

const PROVIDERS = {
  deepseek: {
    name: 'DeepSeek',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
    register: 'https://platform.deepseek.com → 手机号注册 → 送500万tokens',
  },
  groq: {
    name: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.1-8b-instant',
    register: 'https://console.groq.com → Google登录 → 免费Key',
  },
  openai: {
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    register: 'https://platform.openai.com → 需绑卡充值',
  },
  zhipu: {
    name: '智谱GLM',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4-flash',
    register: 'https://open.bigmodel.cn → 手机号 → 送1000万tokens',
  },
  qwen: {
    name: '通义千问',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-turbo',
    register: 'https://dashscope.aliyun.com → 支付宝扫码 → 送百万tokens',
  },
  ollama: {
    name: 'Ollama (本地)',
    url: 'http://localhost:11434/v1/chat/completions',
    model: 'qwen2.5:0.5b',
    register: 'https://ollama.com → 下载安装 → ollama pull qwen2.5',
  },
};

const provider = process.env.LLM_PROVIDER || 'deepseek';
const config = PROVIDERS[provider];

if (!config) {
  console.error(`未知的 LLM_PROVIDER: ${provider}`);
  console.error('可选值:', Object.keys(PROVIDERS).join(', '));
  process.exit(1);
}

const API_KEY = process.env.LLM_API_KEY || (provider === 'ollama' ? 'ollama' : '');
const MODEL   = process.env.LLM_MODEL || config.model;

if (!API_KEY && provider !== 'ollama') {
  console.error(`请在 .env 里设置 LLM_API_KEY`);
  console.error(`获取方式: ${config.register}`);
  process.exit(1);
}

// ═══════════════════════════════════════
//  百度语音识别
// ═══════════════════════════════════════

const BAIDU_API_KEY    = process.env.BAIDU_API_KEY;
const BAIDU_SECRET_KEY = process.env.BAIDU_SECRET_KEY;
let baiduToken    = null;
let baiduTokenExp = 0;

async function getBaiduToken() {
  if (baiduToken && Date.now() < baiduTokenExp) return baiduToken;

  const url = 'https://aip.baidubce.com/oauth/2.0/token'
    + '?grant_type=client_credentials'
    + '&client_id=' + BAIDU_API_KEY
    + '&client_secret=' + BAIDU_SECRET_KEY;

  const res = await fetch(url, { method: 'POST' });
  const data = await res.json();

  if (!data.access_token) {
    throw new Error('百度 Token 获取失败: ' + JSON.stringify(data));
  }

  baiduToken = data.access_token;
  baiduTokenExp = Date.now() + (data.expires_in - 3600) * 1000; // 提前1小时刷新
  console.log('  🔑 百度 Token 已刷新, 有效期', Math.round(data.expires_in / 86400), '天');
  return baiduToken;
}

async function baiduASR(audioBuffer) {
  const token = await getBaiduToken();
  const speechBase64 = audioBuffer.toString('base64');

  const res = await fetch('https://vop.baidu.com/server_api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format:  'wav',
      rate:    16000,
      channel: 1,
      cuid:    'web-speech-ai',
      token:   token,
      len:     audioBuffer.length,
      speech:  speechBase64,
    }),
  });

  const data = await res.json();

  if (data.err_no !== 0) {
    throw new Error('语音识别失败: ' + data.err_msg + ' (err_no=' + data.err_no + ')');
  }

  return data.result[0] || '';
}

// ═══════════════════════════════════════
//  Express + Socket.io
// ═══════════════════════════════════════

const express = require('express');
const app = express();

app.use(express.static(__dirname + '/views'));
app.use(express.static(__dirname + '/public'));

const server = app.listen(process.env.PORT || 5000, async () => {
  console.log(`\n  ✅ 服务已启动 → http://localhost:${server.address().port}`);
  console.log(`  🤖 AI: ${config.name} (${MODEL})`);
  if (provider === 'ollama') console.log(`  💻 本地运行，无需联网，零成本`);

  if (BAIDU_API_KEY && BAIDU_SECRET_KEY) {
    process.stdout.write('  🎤 百度语音识别... ');
    try {
      await getBaiduToken();
      console.log('就绪');
    } catch (err) {
      console.log('未启用 (' + err.message + ')');
    }
  } else {
    console.log('  ⚠️  未配置百度语音 Key，语音识别不可用');
  }

  console.log(`  🌐 用 Chrome 打开，点麦克风说话\n`);
});

const { Server } = require('socket.io');
const io = new Server(server);

app.get('/', (req, res) => {
  res.sendFile('index.html');
});

// ═══════════════════════════════════════
//  AI 调用 (OpenAI 兼容格式)
// ═══════════════════════════════════════

async function askAI(userText) {
  const headers = { 'Content-Type': 'application/json' };

  if (API_KEY && provider !== 'ollama') {
    headers['Authorization'] = `Bearer ${API_KEY}`;
  }

  const response = await fetch(config.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: MODEL,
      messages: [
        {
          role: 'system',
          content: '你是一个友好的语音助手。用中文回复。回答简洁，控制在2-3句话内，因为用户在听你的语音回复。语气自然像朋友聊天。',
        },
        { role: 'user', content: userText },
      ],
      max_tokens: 200,
      temperature: 0.7,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`${config.name} 返回错误 (${response.status}): ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  return data.choices[0].message.content;
}

// ═══════════════════════════════════════
//  语音对话
// ═══════════════════════════════════════

io.on('connection', (socket) => {
  console.log('📱 用户已连接');

  // 接收前端录制的音频 → 百度 ASR → LLM → 回复
  socket.on('speech audio', async (audioBuffer) => {
    console.log('🎤 收到语音, 大小:', (audioBuffer.length / 1024).toFixed(1), 'KB');

    try {
      const text = await baiduASR(audioBuffer);
      if (!text.trim()) {
        socket.emit('speech result', '没听清，请重试');
        socket.emit('bot reply', '抱歉，我没听清你说什么，能再说一遍吗？');
        return;
      }

      console.log('📝 识别:', text);
      socket.emit('speech result', text);

      // 立即送给 AI
      console.log('🤖 发给', config.name + '...');
      const aiText = await askAI(text);
      console.log('🤖', config.name + ':', aiText);
      socket.emit('bot reply', aiText);

    } catch (err) {
      console.error('❌', err.message);
      socket.emit('speech result', '识别失败: ' + err.message);
      socket.emit('bot reply', '抱歉，语音识别出了点问题，请稍后再试。');
    }
  });

  // 保留手动输入通道（调试用）
  socket.on('chat message', async (text) => {
    console.log('⌨️  文字输入:', text);

    try {
      const aiText = await askAI(text);
      console.log('🤖', config.name + ':', aiText);
      socket.emit('bot reply', aiText);
    } catch (err) {
      console.error('❌', err.message);
      socket.emit('bot reply', '抱歉，AI 暂时无法回复，请稍后再试。');
    }
  });

  socket.on('disconnect', () => {
    console.log('📱 用户已断开');
  });
});
