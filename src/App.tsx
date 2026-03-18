import React, { useState, useEffect, useRef } from 'react';
import './App.css';

const VOICE_OPTIONS = [
  { id: 'Aoede', label: 'Aoede - 微风' }, { id: 'Zephyr', label: 'Zephyr - 明亮' },
  { id: 'Puck', label: 'Puck - 欢快' }, { id: 'Charon', label: 'Charon - 信息丰富' },
  { id: 'Kore', label: 'Kore - 坚定' }, { id: 'Fenrir', label: 'Fenrir - 兴奋' },
  { id: 'Leda', label: 'Leda - 青春' }, { id: 'Orus', label: 'Orus - 正式' }
];

type Transcript = { speaker: 'user' | 'ai' | 'system'; text: string; id: number };
type SystemLog = { time: string; text: string; id: number };

function App() {
  // === 持久化状态初始化 ===
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [wsUrl, setWsUrl] = useState(() => localStorage.getItem('wsUrl') || 'ws://localhost:8000/ws/interview');
  const [language, setLanguage] = useState(() => localStorage.getItem('language') || '中文 (Chinese)');
  const [position, setPosition] = useState(() => localStorage.getItem('position') || 'AI开发工程师');
  const [voice, setVoice] = useState(() => localStorage.getItem('voice') || 'Aoede');
  const [selectedMic, setSelectedMic] = useState(() => localStorage.getItem('selectedMic') || '');

  // === 运行时状态 ===
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'ready' | 'paused'>('disconnected');

  // 核心！用来控制球体发光的开关，不解析音频段，只看是否有音频排队播放
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);

  // 保留原有的 transcript 接口用于后台拼接，但不再UI渲染具体对话
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  // 新增日志流，用于右侧显示高级控制台效果
  const [sysLogs, setSysLogs] = useState<SystemLog[]>([]);

  // === 核心实例引用 ===
  const logEndRef = useRef<HTMLDivElement>(null);
  const ws = useRef<WebSocket | null>(null);
  const audioContext = useRef<AudioContext | null>(null);
  const mediaStream = useRef<MediaStream | null>(null);
  const audioProcessor = useRef<ScriptProcessorNode | null>(null);
  const nextPlayTime = useRef<number>(0);
  const activeAudioNodes = useRef<Set<AudioBufferSourceNode>>(new Set());

  // === 各种副作用监视 ===
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('wsUrl', wsUrl);
    localStorage.setItem('language', language);
    localStorage.setItem('position', position);
    localStorage.setItem('voice', voice);
    localStorage.setItem('selectedMic', selectedMic);
  }, [wsUrl, language, position, voice, selectedMic]);

  useEffect(() => {
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      navigator.mediaDevices.enumerateDevices().then(devices => {
        const audioInputs = devices.filter(d => d.kind === 'audioinput');
        setMics(audioInputs);
        if (audioInputs.length > 0 && !selectedMic) setSelectedMic(audioInputs[0].deviceId);
      });
      stream.getTracks().forEach(t => t.stop());
    }).catch(err => console.error("无法获取麦克风权限", err));
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [sysLogs]);

  // 工具：追加系统日志
  const addLog = (text: string) => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setSysLogs(prev => [...prev, { time, text, id: Date.now() }]);
  };

  // === 核心逻辑函数 (原封不动保留) ===
  const int16ToBase64 = (int16Array: Int16Array) => {
    const uint8Array = new Uint8Array(int16Array.buffer);
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < uint8Array.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, Array.from(uint8Array.slice(i, i + chunkSize)));
    }
    return btoa(binary);
  };

  const clearAudioQueue = () => {
    activeAudioNodes.current.forEach(source => { try { source.stop(); } catch (e) {} });
    activeAudioNodes.current.clear();
    if (audioContext.current) nextPlayTime.current = audioContext.current.currentTime;
    // 队列清空时，关闭AI讲话特效
    setIsAiSpeaking(false);
  };

  const playBase64Audio = (base64Data: string) => {
    if (!audioContext.current) return;
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
    const int16Array = new Int16Array(bytes.buffer);
    const float32Array = new Float32Array(int16Array.length);
    for (let i = 0; i < int16Array.length; i++) float32Array[i] = int16Array[i] / 0x8000;

    const audioBuffer = audioContext.current.createBuffer(1, float32Array.length, 24000);
    audioBuffer.getChannelData(0).set(float32Array);
    const source = audioContext.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContext.current.destination);

    // 只要有音频入队，就开始球体特效
    setIsAiSpeaking(true);

    source.onended = () => {
      activeAudioNodes.current.delete(source);
      // 如果队列空了，代表AI说完了，停止发光
      if (activeAudioNodes.current.size === 0) {
        setIsAiSpeaking(false);
      }
    };

    activeAudioNodes.current.add(source);
    if (nextPlayTime.current < audioContext.current.currentTime) nextPlayTime.current = audioContext.current.currentTime;
    source.start(nextPlayTime.current);
    nextPlayTime.current += audioBuffer.duration;
  };

  const startInterview = async () => {
    try {
      setStatus('connecting');
      addLog('初始化 WebSocket 连接...');
      setTranscripts([]);
      audioContext.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      nextPlayTime.current = audioContext.current.currentTime;

      ws.current = new WebSocket(wsUrl);

      ws.current.onopen = () => {
        addLog('连接成功，正在发送握手数据配置...');
        ws.current?.send(JSON.stringify({ action: 'start', payload: { language, position, voice } }));
      };

      ws.current.onmessage = (event) => {
        const res = JSON.parse(event.data);
        if (res.event === 'status') {
          if (res.payload.status === 'ready') {
            setStatus('ready');
            addLog('环境就绪。AI 面试官已上线。');
          }
        } else if (res.event === 'interrupted') {
          clearAudioQueue(); // 清理音频，内含关闭特效逻辑
          addLog('检测到用户插话，AI 已被打断并停止播放。');
          setTranscripts(prev => [...prev, { speaker: 'system', text: 'AI 被打断', id: Date.now() }]);
        } else if (res.event === 'transcript') {
          // 接口和拼接逻辑完整保留，只是UI不渲染文字
          setTranscripts(prev => {
            const last = prev[prev.length - 1];
            if (last && last.speaker === res.payload.speaker) {
              const updated = [...prev];
              updated[updated.length - 1] = { ...last, text: last.text + res.payload.text };
              return updated;
            }
            return [...prev, { speaker: res.payload.speaker, text: res.payload.text, id: Date.now() }];
          });
        } else if (res.event === 'audio') {
          playBase64Audio(res.payload.data);
        }
      };

      ws.current.onclose = () => {
        setStatus('disconnected');
        addLog('连接已断开，会话结束。');
        stopAudioCapture();
      };

      addLog('正在请求麦克风设备权限...');
      mediaStream.current = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: selectedMic ? { exact: selectedMic } : undefined, echoCancellation: true, noiseSuppression: true }
      });
      addLog('麦克风采集中...');

      const source = audioContext.current.createMediaStreamSource(mediaStream.current);
      audioProcessor.current = audioContext.current.createScriptProcessor(4096, 1, 1);
      audioProcessor.current.onaudioprocess = (e) => {
        if (ws.current?.readyState !== WebSocket.OPEN || status === 'paused') return;
        const float32Data = e.inputBuffer.getChannelData(0);
        const int16Data = new Int16Array(float32Data.length);
        for (let i = 0; i < float32Data.length; i++) int16Data[i] = Math.max(-1, Math.min(1, float32Data[i])) * 0x7FFF;
        ws.current.send(JSON.stringify({ action: 'audio', payload: { data: int16ToBase64(int16Data) } }));
      };
      source.connect(audioProcessor.current);
      audioProcessor.current.connect(audioContext.current.destination);
    } catch (err: any) {
      setStatus('disconnected');
      addLog(`致命错误: ${err.message}`);
    }
  };

  const sendControl = (command: 'pause' | 'resume' | 'end') => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ action: 'control', payload: { command } }));
      if (command === 'pause') {
        setStatus('paused');
        addLog('用户暂停了会话。');
        clearAudioQueue();
      }
      if (command === 'resume') {
        setStatus('ready');
        addLog('会话已恢复。');
      }
      if (command === 'end') {
        setStatus('disconnected');
        stopAudioCapture();
        ws.current.close();
      }
    }
  };

  const stopAudioCapture = () => {
    clearAudioQueue();
    if (audioProcessor.current) { audioProcessor.current.disconnect(); audioProcessor.current = null; }
    if (mediaStream.current) { mediaStream.current.getTracks().forEach(t => t.stop()); mediaStream.current = null; }
    if (audioContext.current?.state !== 'closed') audioContext.current?.close();
  };

  return (
      <div className="app-wrapper">
        {/* --- 左侧面板 --- */}
        <aside className="sidebar">

          {/* 动态悬浮球区域 */}
          <div className="orb-container">
            <div className={`orb ${isAiSpeaking ? 'speaking' : ''}`}></div>
            <div className={`status-text ${status}`}>
              {status === 'disconnected' ? 'DISCONNECTED' : status === 'connecting' ? 'CONNECTING...' : status === 'ready' ? 'READY / LISTENING' : 'PAUSED'}
            </div>
          </div>

          {/* 表单配置 (保留Localstorage逻辑) */}
          <div className="config-section">
            <div className="input-group">
              <label>ENDPOINT</label>
              <input type="text" value={wsUrl} onChange={e => setWsUrl(e.target.value)} disabled={status !== 'disconnected'} />
            </div>
            <div className="input-group">
              <label>LANGUAGE</label>
              <select value={language} onChange={e => setLanguage(e.target.value)} disabled={status !== 'disconnected'}>
                <option value="中文 (Chinese)">中文 (Chinese)</option>
                <option value="英文 (English)">英文 (English)</option>
                <option value="日文 (Japanese)">日文 (Japanese)</option>
              </select>
            </div>
            <div className="input-group">
              <label>POSITION</label>
              <input type="text" value={position} onChange={e => setPosition(e.target.value)} disabled={status !== 'disconnected'} />
            </div>
            <div className="input-group">
              <label>VOICE MODEL</label>
              <select value={voice} onChange={e => setVoice(e.target.value)} disabled={status !== 'disconnected'}>
                {VOICE_OPTIONS.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </div>
            <div className="input-group">
              <label>MICROPHONE</label>
              <select value={selectedMic} onChange={e => setSelectedMic(e.target.value)} disabled={status !== 'disconnected'}>
                {mics.map(m => <option key={m.deviceId} value={m.deviceId}>{m.label || `Mic ${m.deviceId.slice(0,5)}`}</option>)}
              </select>
            </div>
          </div>

          {/* 底部控制按钮 */}
          <div className="control-buttons">
            {status === 'disconnected' ? (
                <button className="btn-primary" onClick={startInterview}>⚡ 开启 AI 面试</button>
            ) : (
                <>
                  {status === 'ready' ? (
                      <button className="btn-warning" onClick={() => sendControl('pause')}>⏸️ 暂停会话</button>
                  ) : (
                      <button className="btn-primary" onClick={() => sendControl('resume')}>▶️ 继续会话</button>
                  )}
                  <button className="btn-danger" onClick={() => sendControl('end')}>🛑 结束面试</button>
                </>
            )}
          </div>
        </aside>

        {/* --- 右侧主要区域 (看板化) --- */}
        <main className="main-content">
          <header className="top-bar">
            <h2>AI 面试官信息看板</h2>
            <button className="theme-toggle" onClick={() => setTheme(t => t === 'light' ? 'dark' : 'light')}>
              {theme === 'light' ? '🌙 深色模式' : '☀️ 浅色模式'}
            </button>
          </header>

          <div className="dashboard-grid">

            {/* 左侧卡片：上下文与提示 */}
            <div className="card">
              <h3>📋 职位描述与上下文</h3>
              <div className="context-content">
                <p>当前申请职位：<strong>{position}</strong></p>
                <p>语言环境：<strong>{language.split(' ')[0]}</strong></p>
                <br />
                <p>正在进行的 AI 面试将围绕该岗位的核心技能进行。 AI 面试官会评估您的技术能力、沟通技巧和逻辑思维。</p>
                <p>请直接对着麦克风回答问题。 您可以随时打断 AI 进行补充。</p>
              </div>
            </div>

            {/* 右侧卡片：系统日志终端 (替换掉原先的对话气泡) */}
            <div className="card">
              <h3>🎛️ 实时交互日志</h3>
              <div className="log-container">
                {sysLogs.length === 0 ? (
                    <div className="empty-state">等待交互数据...</div>
                ) : (
                    sysLogs.map(log => (
                        <div key={log.id} className="log-item">
                          <span className="log-time">[{log.time}]</span>
                          <span className="log-text">{log.text}</span>
                        </div>
                    ))
                )}
                <div ref={logEndRef} />
              </div>
            </div>

          </div>
        </main>
      </div>
  );
}

export default App;