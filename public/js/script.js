'use strict';

const socket = io();

const outputYou = document.querySelector('.output-you');
const outputBot = document.querySelector('.output-bot');
const button = document.querySelector('button');

// ═══════════════════════════════════════
//  音频录制（替代 Google SpeechRecognition）
// ═══════════════════════════════════════

let isRecording = false;
let audioContext = null;
let scriptProcessor = null;
let audioStream = null;
let pcmChunks = [];

async function startRecording() {
  try {
    audioStream = await navigator.mediaDevices.getUserMedia({
      audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true, noiseSuppression: true }
    });
  } catch (err) {
    outputBot.textContent = '无法访问麦克风，请检查权限: ' + err.message;
    button.classList.remove('listening');
    return;
  }

  audioContext = new AudioContext({ sampleRate: 16000 });
  const source = audioContext.createMediaStreamSource(audioStream);

  // ScriptProcessorNode 虽然标记为 deprecated，但在所有浏览器中都能用
  // AudioWorklet 太复杂，这个 demo 用 ScriptProcessor 足够
  scriptProcessor = audioContext.createScriptProcessor(4096, 1, 1);
  pcmChunks = [];

  scriptProcessor.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    // Float32 [-1, 1] → Int16
    const pcm = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    pcmChunks.push(pcm);
  };

  source.connect(scriptProcessor);
  scriptProcessor.connect(audioContext.destination);
  isRecording = true;
}

function stopRecording() {
  if (scriptProcessor) {
    scriptProcessor.disconnect();
    scriptProcessor = null;
  }
  if (audioStream) {
    audioStream.getTracks().forEach(t => t.stop());
    audioStream = null;
  }
  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }
  isRecording = false;

  // 构建 WAV
  const totalSamples = pcmChunks.reduce((sum, c) => sum + c.length, 0);
  const dataSize = totalSamples * 2;   // 16-bit = 2 bytes/sample
  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);

  function wstr(offs, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(offs + i, s.charCodeAt(i));
  }

  wstr(0,  'RIFF');
  view.setUint32(4,  36 + dataSize, true);
  wstr(8,  'WAVE');
  wstr(12, 'fmt ');
  view.setUint32(16, 16, true);        // PCM chunk size
  view.setUint16(20, 1,  true);        // PCM
  view.setUint16(22, 1,  true);        // mono
  view.setUint32(24, 16000, true);     // sample rate
  view.setUint32(28, 32000, true);     // byte rate
  view.setUint16(32, 2,  true);        // block align
  view.setUint16(34, 16, true);        // bits per sample
  wstr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const chunk of pcmChunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  pcmChunks = [];
  return wavBuffer;
}

// ═══════════════════════════════════════
//  按钮交互
// ═══════════════════════════════════════

if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  outputBot.textContent = '你的浏览器不支持麦克风录音，请用 Chrome 打开。';
  button.disabled = true;
} else {
  button.addEventListener('click', async () => {
    if (isRecording) {
      // 停止录音
      button.classList.remove('listening');
      outputYou.textContent = '... 识别中 ...';
      const wavBuffer = stopRecording();

      if (wavBuffer.byteLength <= 44) {
        outputYou.textContent = '录音太短，请重试';
        return;
      }

      // 发送给后端 → 百度 ASR
      socket.emit('speech audio', wavBuffer);
    } else {
      // 开始录音
      button.classList.add('listening');
      outputYou.textContent = '... 正在听 ...';
      outputBot.textContent = '...';
      await startRecording();
    }
  });
}

// ═══════════════════════════════════════
//  服务器事件
// ═══════════════════════════════════════

// 百度 ASR 识别结果
socket.on('speech result', (text) => {
  outputYou.textContent = text;
});

// AI 回复 → 朗读
function synthVoice(text) {
  const synth = window.speechSynthesis;
  // 取消未播完的语音，避免累积
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance();
  utterance.text = text;
  utterance.lang = 'zh-CN';
  utterance.rate = 1.1;
  synth.speak(utterance);
}

socket.on('bot reply', (replyText) => {
  if (!replyText || replyText.trim() === '') {
    replyText = '(AI 没有回复...)';
  }
  outputBot.textContent = replyText;
  synthVoice(replyText);
});
