# 零成本 AI 语音助手：Web Speech API + DeepSeek，浏览器即用

> 原项目来自 [girliemac/web-speech-ai](https://github.com/girliemac/web-speech-ai)，已全面升级为多 LLM 支持 + 百度语音识别的国内可用版本。

## 效果

打开 Chrome 网页 → 点麦克风 → 说话 → AI 语音回答你。全程**免费、免代理、免安装**。

![效果图](ai-bot-demo.mov)

## 痛点 & 解决方案

### 原项目的问题

原版用 Google Web Speech API 做语音识别 + API.ai（现 Dialogflow）做对话——两个服务在国内都被墙。

### 我的改进

| 模块 | 原版 | 改进版 |
|:--|:--|:--|
| 语音识别 | Google Web Speech API（被墙） | **百度语音识别**（国内直连） |
| AI 对话 | API.ai（已废弃） | **DeepSeek / 智谱 / 通义千问 / Groq / Ollama** 六选一 |
| 语音合成 | Web Speech TTS | 保留（无需联网，本地即可） |
| 界面 | 英文 | **全中文** |

## 技术架构

```
┌─────────────────────────────────────────────┐
│  浏览器 (Chrome)                             │
│  ┌──────────┐  ┌──────────┐  ┌───────────┐ │
│  │ 麦克风录音 │  │ Socket.io│  │ TTS 朗读   │ │
│  │ → WAV编码 │  │ 双向通信  │  │ SpeechSynth│ │
│  └─────┬─────┘  └────┬─────┘  └─────┬─────┘ │
└────────┼──────────────┼──────────────┼───────┘
         │ Audio Buffer │              │
         ▼              ▼              ▼
┌─────────────────────────────────────────────┐
│  Node.js 服务器 (index.js)                    │
│  ┌──────────┐  ┌──────────┐  ┌───────────┐ │
│  │ 百度 ASR  │→│ 多 LLM   │→│ emit 回复  │ │
│  │ 语音转文字 │  │ 文字→回复 │  │           │ │
│  └──────────┘  └──────────┘  └───────────┘ │
└─────────────────────────────────────────────┘
```

## 核心实现

### 1. 浏览器录音 + WAV 编码（替代 SpeechRecognition）

原版直接调 `SpeechRecognition`，流量走 Google 服务器。改进版用 `getUserMedia` 在浏览器本地录 PCM 音频，拼装 WAV 格式后通过 Socket.io 发送到后端。

```javascript
// 开始录音
const stream = await navigator.mediaDevices.getUserMedia({
  audio: { sampleRate: 16000, channelCount: 1 }
});
const audioContext = new AudioContext({ sampleRate: 16000 });
const source = audioContext.createMediaStreamSource(stream);

// ScriptProcessorNode 采集 PCM 原始数据
scriptProcessor = audioContext.createScriptProcessor(4096, 1, 1);
scriptProcessor.onaudioprocess = (e) => {
  const input = e.inputBuffer.getChannelData(0);
  // Float32 [-1,1] → Int16 PCM
  const pcm = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    pcm[i] = input[i] < 0 ? input[i] * 0x8000 : input[i] * 0x7FFF;
  }
  pcmChunks.push(pcm);
};
```

停止录音后，拼接 WAV 文件头 + PCM 数据：

```javascript
function buildWav(pcmChunks) {
  // 44 字节 WAV 头
  const view = new DataView(new ArrayBuffer(44 + totalSamples * 2));
  // "RIFF", "WAVE", "fmt ", "data" chunks...
  view.setUint16(20, 1, true);   // PCM 格式
  view.setUint16(22, 1, true);   // 单声道
  view.setUint32(24, 16000, true); // 采样率 16kHz
  view.setUint16(34, 16, true);  // 16bit 位深
  // ... 填充采样数据
  return wavBuffer;
}
```

### 2. 百度语音识别 API（后端）

WAV 传到后端后，调百度 ASR。先拿 token：

```javascript
// OAuth 获取 access_token（有效期 30 天，缓存复用）
async function getBaiduToken() {
  const url = 'https://aip.baidubce.com/oauth/2.0/token'
    + '?grant_type=client_credentials'
    + '&client_id=' + BAIDU_API_KEY
    + '&client_secret=' + BAIDU_SECRET_KEY;
  const res = await fetch(url, { method: 'POST' });
  const data = await res.json();
  return data.access_token;
}
```

再发语音识别请求：

```javascript
async function baiduASR(audioBuffer) {
  const res = await fetch('https://vop.baidu.com/server_api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format:  'wav',
      rate:    16000,
      channel: 1,
      token:   token,
      len:     audioBuffer.length,
      speech:  audioBuffer.toString('base64'),
    }),
  });
  const data = await res.json();
  return data.result[0]; // 识别结果
}
```

### 3. 多 LLM 可切换（改 .env 即可）

```javascript
const PROVIDERS = {
  deepseek: {
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
  },
  qwen: {
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-turbo',
  },
  ollama: {
    url: 'http://localhost:11434/v1/chat/completions',
    model: 'qwen2.5:0.5b',
  },
  // ... 还有 groq, zhipu, openai
};
```

六家 API 全部是 OpenAI 兼容格式，同一个 `askAI()` 函数通吃，无需写适配层。

### 4. 全流程串联（Socket.io）

```javascript
io.on('connection', (socket) => {
  socket.on('speech audio', async (audioBuffer) => {
    // 1. 百度 ASR 识别
    const text = await baiduASR(audioBuffer);
    socket.emit('speech result', text); // 显示给用户

    // 2. 送给 LLM
    const reply = await askAI(text);
    socket.emit('bot reply', reply);    // AI 回复 + TTS
  });
});
```

前端收到 `bot reply` 后，调 `SpeechSynthesis` 朗读（这个本地完成，不依赖外部服务）。

## 如何部署

### 1. 注册百度语音识别

[百度 AI 开放平台](https://console.bce.baidu.com) → 语音技术 → 创建应用 → 复制 API Key + Secret Key

### 2. 注册 AI 服务（选一个）

| 服务商 | 地址 | 免费额度 |
|:--|:--|:--|
| DeepSeek | platform.deepseek.com | 500 万 tokens（手机号注册） |
| 智谱 GLM | open.bigmodel.cn | 1000 万 tokens |
| 通义千问 | dashscope.aliyun.com | 百万 tokens |
| Ollama | ollama.com 下载安装 | **无限**（本地跑，零成本） |

### 3. 配置 .env

```env
LLM_PROVIDER=deepseek
LLM_API_KEY=sk-你的key
BAIDU_API_KEY=你的百度API_KEY
BAIDU_SECRET_KEY=你的百度SECRET_KEY
```

### 4. 启动

```bash
git clone https://github.com/CAira116/web-speech-ai.git
cd web-speech-ai
npm install
npm start
```

Chrome 打开 `http://localhost:5000`，点麦克风说话。

## 为什么不用 WebSocket 直连语音服务？

有同学可能问：为什么不前端直接调百度语音 API？

因为百度 ASR 需要 Access Token（用 Secret Key 换），Secret Key 暴露在前端不安全。所以前端只录音 → 后端鉴权调 ASR → 返回文本，**API 密钥全程不离开服务器**。

## 总结

这个项目只用了 150 行后端 + 120 行前端，实现了一个完整的语音对话系统。核心思路：**浏览器录音（免费）+ Socket.io 双向通信（免费）+ 百度语音识别（每日 5 万次免费）+ DeepSeek（百万 tokens 免费）+ 浏览器自带 TTS（免费）**，整套零成本。

完整的代码和配置说明在 GitHub 仓库：

👉 [github.com/CAira116/web-speech-ai](https://github.com/CAira116/web-speech-ai)

---

*如果你觉得有用，欢迎 Star ⭐️。有问题可以提 Issue。*
