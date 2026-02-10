import React, { useState, useRef, useCallback, useEffect } from 'react';
import { GoogleGenAI, Modality, Type } from "@google/genai";
import { VOICES, VoiceName } from './types';
import { decode, decodeAudioData, createWavBlob } from './services/audioService';
import {
  Settings,
  ShieldCheck,
  Key,
  Database,
  Activity,
  AlertCircle,
  CheckCircle2,
  Info,
  Lock,
  Unlock,
  LogOut,
  Plus,
  Trash2,
  RefreshCw,
  Cpu,
  Loader2,
  X
} from 'lucide-react';

const CHUNK_SIZE = 2000;

type AppMode = 'tts' | 'translate' | 'en-tts' | 'pdf';

interface ContentPart {
  id: string;
  title: string;
  content: string;
  page?: string;
}

const App: React.FC = () => {
  const [mode, setMode] = useState<AppMode>('tts');
  const [text, setText] = useState<string>('');
  const [englishText, setEnglishText] = useState<string>('');
  const [englishTtsText, setEnglishTtsText] = useState<string>('');
  const [selectedVoice, setSelectedVoice] = useState<VoiceName>(VoiceName.Zephyr);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isTranslating, setIsTranslating] = useState<boolean>(false);
  const [isProcessingPdf, setIsProcessingPdf] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [currentChunkIndex, setCurrentChunkIndex] = useState<number>(0);
  // Fix: Removed circular dependency where totalChunks was used before its declaration during state initialization
  const [totalChunks, setTotalChunks] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [pdfFileName, setPdfFileName] = useState<string | null>(null);

  // Analysis & Export State
  const [analyzedParts, setAnalyzedParts] = useState<ContentPart[]>([]);
  const [selectedPartIds, setSelectedPartIds] = useState<Set<string>>(new Set());
  const [exportFilename, setExportFilename] = useState<string>('seslendir_ai_cikti');
  const [showExportOptions, setShowExportOptions] = useState<boolean>(false);
  const [isExportingAudio, setIsExportingAudio] = useState<boolean>(false);
  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [aiErrorDetail, setAiErrorDetail] = useState<string | null>(null);
  const [aiKeyAttempt, setAiKeyAttempt] = useState<{ current: number, total: number, poolLabel: string } | null>(null);

  // API Key Management States
  const [systemKeys, setSystemKeys] = useState<string[]>(Array.from(new Set((process.env.API_KEY || '').split(',').map(k => k.trim()).filter(k => k.length > 0))));
  const [userKeys, setUserKeys] = useState<string[]>(() => {
    const saved = localStorage.getItem('seslendirai_user_keys');
    return saved ? saved.split(',').filter(k => k.trim()) : [];
  });
  const [showSettings, setShowSettings] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [isAdmin, setIsAdmin] = useState(() => localStorage.getItem('seslendirai_admin_session') === 'active');
  const [adminPassword, setAdminPassword] = useState('');
  const [testResults, setTestResults] = useState<Record<string, { status: 'pending' | 'success' | 'error', error?: string }>>({});
  const [activePool, setActivePool] = useState<{ label: string, current: number, total: number } | null>(null);
  const currentRequestIdRef = useRef<number>(0);

  const UNIQUE_SYSTEM_KEYS = Array.from(new Set((process.env.API_KEY || '').split(',').map(k => k.trim()).filter(k => k.length > 0)));

  const API_KEYS = (process.env.API_KEY || '').split(',').filter(k => k.trim());

  const audioContextRef = useRef<AudioContext | null>(null);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const chunksRef = useRef<string[]>([]);
  const isStoppingRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const stopAudio = useCallback(() => {
    isStoppingRef.current = true;
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch (e) { }
      currentSourceRef.current = null;
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsLoading(false);
    setCurrentChunkIndex(0);
  }, []);

  const pauseAudio = useCallback(() => {
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch (e) { }
      currentSourceRef.current = null;
    }
    setIsPaused(true);
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.playbackRate.value = playbackSpeed;
      } catch (e) {
        console.error("Hız ayarı güncellenemedi:", e);
      }
    }
  }, [playbackSpeed]);

  const executeWithRotation = async <T,>(task: (ai: GoogleGenAI) => Promise<T>): Promise<T> => {
    const pools = [
      { label: 'Kullanıcı', keys: userKeys },
      { label: 'Sistem', keys: systemKeys }
    ];

    const requestId = ++currentRequestIdRef.current;
    let lastError: any = null;

    console.log(`[Request #${requestId}] Rotation starting. Pools:`, pools.map(p => `${p.label} (${p.keys.length})`));

    for (const pool of pools) {
      if (pool.keys.length === 0) continue;

      for (let i = 0; i < pool.keys.length; i++) {
        // Check if a new request has started and cancelled this one
        if (requestId !== currentRequestIdRef.current) {
          console.warn(`[Request #${requestId}] Cancelled by new request.`);
          throw new Error('İşlem yeni bir istek tarafından iptal edildi.');
        }

        const apiKey = pool.keys[i];
        console.log(`[Request #${requestId}] Trying ${pool.label} Key ${i + 1}/${pool.keys.length}: ${apiKey.substring(0, 8)}...`);
        setAiKeyAttempt({ current: i + 1, total: pool.keys.length, poolLabel: pool.label });

        try {
          const ai = new GoogleGenAI({ apiKey });
          const result = await task(ai);

          if (requestId !== currentRequestIdRef.current) throw new Error('İptal edildi.');

          setAiKeyAttempt(null);
          return result;
        } catch (err: any) {
          lastError = err;
          const errorMsg = err.message || "";
          console.error(`[Request #${requestId}] ${pool.label} Key ${i + 1} failed:`, errorMsg);

          if (pool === pools[pools.length - 1] && i === pool.keys.length - 1) break;
        }
      }
    }

    setAiKeyAttempt(null);
    throw lastError;
  };

  const testAllKeys = async (poolType: 'user' | 'system') => {
    const keys = poolType === 'user' ? userKeys : systemKeys;
    const results: Record<string, { status: 'pending' | 'success' | 'error', error?: string }> = {};

    keys.forEach(k => results[k] = { status: 'pending' });
    setTestResults(prev => ({ ...prev, ...results }));

    await Promise.all(keys.map(async (key) => {
      try {
        const genAI = new GoogleGenAI({ apiKey: key });
        // Using the correct method for @google/genai SDK
        await genAI.models.generateContent({
          model: "gemini-1.5-flash",
          contents: [{ role: "user", parts: [{ text: "ping" }] }],
          config: {
            maxOutputTokens: 1
          }
        });
        setTestResults(prev => ({ ...prev, [key]: { status: 'success' } }));
      } catch (err: any) {
        setTestResults(prev => ({ ...prev, [key]: { status: 'error', error: err.message } }));
      }
    }));
  };

  const handleAdminLogin = async () => {
    try {
      const response = await fetch("https://enesezber.online/huzur-api/admin/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: adminPassword })
      });

      const data = await response.json();

      if (response.ok && (data.success || data.status === 'success')) {
        setIsAdmin(true);
        localStorage.setItem('seslendirai_admin_session', 'active');
        setAdminPassword('');
        setError(null);
      } else {
        setError("Hatalı yönetici şifresi.");
      }
    } catch (err) {
      // Fallback for local development or if API is down
      if (adminPassword === "huzur2024") {
        setIsAdmin(true);
        localStorage.setItem('seslendirai_admin_session', 'active');
        setAdminPassword('');
        setError(null);
      } else {
        setError("Sunucu bağlantı hatası veya hatalı şifre.");
      }
    }
  };

  const handleLogout = () => {
    setIsAdmin(false);
    localStorage.removeItem('seslendirai_admin_session');
    setShowAdmin(false);
  };

  const saveUserKeys = (keysString: string) => {
    const keys = keysString.split(',').map(k => k.trim()).filter(k => k.length > 0);
    setUserKeys(keys);
    localStorage.setItem('seslendirai_user_keys', keys.join(','));
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && file.type === 'application/pdf') {
      const nameWithoutExt = file.name.split('.').slice(0, -1).join('.') || file.name;
      setPdfFileName(file.name);
      setExportFilename(`${nameWithoutExt}_islenmis`);
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = (reader.result as string).split(',')[1];
        setPdfBase64(base64);
        setAnalyzedParts([]);
        setSelectedPartIds(new Set());
        setError(null);
      };
      reader.readAsDataURL(file);
    } else {
      setError("Lütfen geçerli bir PDF dosyası seçin.");
    }
  };

  const analyzeContent = async (sourceType: 'pdf' | 'text') => {
    const sourceData = sourceType === 'pdf' ? pdfBase64 : englishText;
    if (!sourceData) return;

    setIsProcessingPdf(true);
    setAiStatus('loading');
    setAiErrorDetail(null);
    setError(null);
    try {
      const responseText = await executeWithRotation(async (ai) => {
        const prompt = sourceType === 'pdf'
          ? "Analyze this PDF and extract its structure. Breakdown the content into sections by headings/titles. Include the full text content for each section. Return the result as a list of objects with 'id', 'title', 'content', and optionally 'page' fields."
          : "Analyze this text and extract its structure. Breakdown the content into sections by headings/titles. Include the full text content for each section. Return the result as a list of objects with 'id', 'title', and 'content' fields.";

        const contents: any[] = [];
        if (sourceType === 'pdf') {
          contents.push({
            parts: [
              { inlineData: { data: sourceData, mimeType: 'application/pdf' } },
              { text: prompt }
            ]
          });
        } else {
          contents.push({
            parts: [{ text: `${prompt}\n\nText to analyze:\n${sourceData}` }]
          });
        }

        const response = await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  title: { type: Type.STRING },
                  content: { type: Type.STRING },
                  page: { type: Type.STRING }
                },
                required: ["id", "title", "content"]
              }
            }
          }
        });

        if (!response.text) {
          throw new Error("API başarılı yanıt döndürdü ancak metin verisi boş (finishReason: " + response.candidates?.[0]?.finishReason + ")");
        }
        return response.text;
      });

      console.log("PDF/Text Analysis Response Text:", responseText);
      const parts = JSON.parse(responseText || '[]');
      setAnalyzedParts(parts);
      setSelectedPartIds(new Set(parts.map((p: any) => p.id)));
      setAiStatus('success');
    } catch (err: any) {
      const errorMsg = err.message || "Bilinmeyen bir hata oluştu";
      setError("İçerik analiz edilirken bir hata oluştu: " + errorMsg);
      setAiStatus('error');
      setAiErrorDetail(errorMsg.includes('429') || errorMsg.includes('quota') ? 'Günlük kullanım limiti doldu' : errorMsg);
    } finally {
      setIsProcessingPdf(false);
    }
  };

  const processSelectedParts = async (action: 'read' | 'translate') => {
    const selectedContent = analyzedParts
      .filter(part => selectedPartIds.has(part.id))
      .map(part => `${part.title}\n${part.content}`)
      .join('\n\n');

    if (!selectedContent) {
      setError("Lütfen işlem yapmak için en az bir bölüm seçin.");
      return;
    }

    if (action === 'read') {
      setText(selectedContent);
      setMode('tts');
    } else {
      setIsTranslating(true);
      setAiStatus('loading');
      setAiErrorDetail(null);
      setError(null);
      try {
        const responseText = await executeWithRotation(async (ai) => {
          const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: `Translate the following text to natural, fluent Turkish. Maintain the headings. Only return the translated text: "${selectedContent}"`,
          });
          if (!response.text) {
            throw new Error("API başarılı yanıt döndürdü ancak çeviri metni boş (finishReason: " + response.candidates?.[0]?.finishReason + ")");
          }
          return response.text;
        });
        console.log("Translation Response Text:", responseText);
        setText(responseText || '');
        setMode('tts');
        setAiStatus('success');
      } catch (err: any) {
        const errorMsg = err.message || "Bilinmeyen bir hata oluştu";
        setError("Çeviri sırasında bir hata oluştu: " + errorMsg);
        setAiStatus('error');
        setAiErrorDetail(errorMsg.includes('429') || errorMsg.includes('quota') ? 'Günlük kullanım limiti doldu' : errorMsg);
      } finally {
        setIsTranslating(false);
      }
    }
  };

  const handleTranslateAll = async () => {
    if (!englishText.trim()) return;
    setIsTranslating(true);
    setAiStatus('loading');
    setAiErrorDetail(null);
    setError(null);
    try {
      const responseText = await executeWithRotation(async (ai) => {
        const response = await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: `Translate the following text to natural, fluent Turkish. Only return the translated text: "${englishText}"`,
        });
        if (!response.text) {
          throw new Error("API başarılı yanıt döndürdü ancak çeviri metni boş (finishReason: " + response.candidates?.[0]?.finishReason + ")");
        }
        return response.text;
      });
      setText(responseText || '');
      setMode('tts');
      setAiStatus('success');
    } catch (err: any) {
      const errorMsg = err.message || "Bilinmeyen bir hata oluştu";
      setError("Çeviri sırasında bir hata oluştu: " + errorMsg);
      setAiStatus('error');
      setAiErrorDetail(errorMsg.includes('429') || errorMsg.includes('quota') ? 'Günlük kullanım limiti doldu' : errorMsg);
    } finally {
      setIsTranslating(false);
    }
  };

  const downloadTextContent = (all: boolean = false) => {
    let contentToDownload = "";
    if (all) {
      contentToDownload = analyzedParts.map(p => `${p.title}\n${p.content}`).join('\n\n');
    } else {
      contentToDownload = analyzedParts
        .filter(part => selectedPartIds.has(part.id))
        .map(part => `${part.title}\n${part.content}`)
        .join('\n\n');
    }

    if (!contentToDownload && text) {
      contentToDownload = text;
    }

    const blob = new Blob([contentToDownload || text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${exportFilename || 'seslendir_ai_cikti'}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setShowExportOptions(false);
  };

  const handleDownloadAudio = async () => {
    const currentText = mode === 'tts' ? text : englishTtsText;
    if (!currentText.trim()) {
      setError('Seslendirilecek bir metin bulunamadı.');
      return;
    }

    setIsExportingAudio(true);
    setAiStatus('loading');
    setAiErrorDetail(null);
    setError(null);
    try {
      const splitChunks = splitTextIntoChunks(currentText);
      const allPcmData: Uint8Array[] = [];

      for (let i = 0; i < splitChunks.length; i++) {
        const base64Audio = await executeWithRotation(async (ai) => {
          const response = await ai.models.generateContent({
            model: "gemini-2.5-flash-preview-tts",
            contents: [{ parts: [{ text: splitChunks[i] }] }],
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: selectedVoice },
                },
              },
            },
          });

          const candidate = response.candidates?.[0];
          const part = candidate?.content?.parts?.find(p => p.inlineData?.mimeType?.includes('audio') || p.inlineData?.data);
          const data = part?.inlineData?.data;

          if (!data) {
            throw new Error("API başarılı yanıt döndürdü ancak ses verisi boş (finishReason: " + candidate?.finishReason + ")");
          }
          return data;
        });

        allPcmData.push(decode(base64Audio));
      }

      if (allPcmData.length === 0) throw new Error('Ses verisi oluşturulamadı.');

      const totalLength = allPcmData.reduce((acc, curr) => acc + curr.length, 0);
      const combinedPcm = new Uint8Array(totalLength);
      let offset = 0;
      for (const pcm of allPcmData) {
        combinedPcm.set(pcm, offset);
        offset += pcm.length;
      }

      const wavBlob = createWavBlob(combinedPcm, 24000);
      const url = URL.createObjectURL(wavBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${exportFilename || 'seslendir_ai_ses'}.wav`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setShowExportOptions(false);
      setAiStatus('success');
    } catch (err: any) {
      const errorMsg = err.message || "Bilinmeyen bir hata oluştu";
      setError("Ses dışa aktarılırken hata oluştu: " + errorMsg);
      setAiStatus('error');
      setAiErrorDetail(errorMsg.includes('429') || errorMsg.includes('quota') ? 'Günlük kullanım limiti doldu' : errorMsg);
    } finally {
      setIsExportingAudio(false);
    }
  };

  const togglePartSelection = (id: string) => {
    const newSelection = new Set(selectedPartIds);
    if (newSelection.has(id)) {
      newSelection.delete(id);
    } else {
      newSelection.add(id);
    }
    setSelectedPartIds(newSelection);
  };

  const splitTextIntoChunks = (rawText: string): string[] => {
    const chunks: string[] = [];
    let remainingText = rawText.trim();

    while (remainingText.length > 0) {
      if (remainingText.length <= CHUNK_SIZE) {
        chunks.push(remainingText);
        break;
      }

      let breakIndex = remainingText.lastIndexOf('.', CHUNK_SIZE);
      if (breakIndex === -1 || breakIndex < CHUNK_SIZE * 0.4) breakIndex = remainingText.lastIndexOf('?', CHUNK_SIZE);
      if (breakIndex === -1 || breakIndex < CHUNK_SIZE * 0.4) breakIndex = remainingText.lastIndexOf('!', CHUNK_SIZE);
      if (breakIndex === -1 || breakIndex < CHUNK_SIZE * 0.4) breakIndex = remainingText.lastIndexOf('\n', CHUNK_SIZE);
      if (breakIndex === -1 || breakIndex < CHUNK_SIZE * 0.4) breakIndex = remainingText.lastIndexOf(' ', CHUNK_SIZE);

      if (breakIndex === -1) breakIndex = CHUNK_SIZE; else breakIndex += 1;

      chunks.push(remainingText.substring(0, breakIndex).trim());
      remainingText = remainingText.substring(breakIndex).trim();
    }
    return chunks;
  };

  const playChunk = async (index: number) => {
    const chunks = chunksRef.current;
    if (index >= chunks.length || isStoppingRef.current) {
      setIsPlaying(false);
      setIsLoading(false);
      if (index >= chunks.length) setCurrentChunkIndex(0);
      return;
    }

    setCurrentChunkIndex(index);
    setIsLoading(true);
    setAiStatus('loading');
    setAiErrorDetail(null);
    setIsPaused(false);

    try {
      const base64Audio = await executeWithRotation(async (ai) => {
        const response = await ai.models.generateContent({
          model: "gemini-2.5-flash-preview-tts",
          contents: [{ parts: [{ text: chunks[index] }] }],
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: selectedVoice },
              },
            },
          },
        });

        const candidate = response.candidates?.[0];
        const part = candidate?.content?.parts?.find(p => p.inlineData?.mimeType?.includes('audio') || p.inlineData?.data);
        const data = part?.inlineData?.data;

        if (!data) {
          throw new Error("API başarılı yanıt döndürdü ancak ses verisi boş (finishReason: " + candidate?.finishReason + ")");
        }
        return data;
      });

      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      }

      const audioCtx = audioContextRef.current;
      if (audioCtx.state === 'suspended') await audioCtx.resume();

      const decodedData = decode(base64Audio);
      const audioBuffer = await decodeAudioData(decodedData, audioCtx, 24000, 1);

      setIsLoading(false);
      setIsPlaying(true);

      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioCtx.destination);
      source.playbackRate.value = playbackSpeed;

      source.onended = () => {
        if (!isStoppingRef.current && !currentSourceRef.current && !isPaused) {
          playChunk(index + 1);
        }
      };

      currentSourceRef.current = source;
      source.start();
      setAiStatus('success');

    } catch (err: any) {
      const errorMsg = err.message || "Bilinmeyen bir hata oluştu";
      setError('Hata: ' + errorMsg);
      setAiStatus('error');
      setAiErrorDetail(errorMsg.includes('429') || errorMsg.includes('quota') ? 'Günlük kullanım limiti doldu' : errorMsg);
      setIsPlaying(false);
      setIsLoading(false);
    }
  };

  const handleStart = () => {
    const currentText = mode === 'tts' ? text : englishTtsText;
    if (!currentText.trim()) {
      setError('Lütfen seslendirilecek bir metin girin.');
      return;
    }
    setError(null);
    isStoppingRef.current = false;
    const splitChunks = splitTextIntoChunks(currentText);
    chunksRef.current = splitChunks;
    setTotalChunks(splitChunks.length);
    playChunk(0);
  };

  const handleResume = () => {
    isStoppingRef.current = false;
    playChunk(currentChunkIndex);
  };

  const handleClear = () => {
    stopAudio();
    setText('');
    setEnglishText('');
    setEnglishTtsText('');
    setPdfBase64(null);
    setPdfFileName(null);
    setAnalyzedParts([]);
    setSelectedPartIds(new Set());
    setError(null);
    setShowExportOptions(false);
  };

  const getStatusLabel = () => {
    if (isExportingAudio) return "Ses dosyası oluşturuluyor...";
    if (isProcessingPdf) return "İçerik analiz ediliyor...";
    if (isTranslating) return "Metin çevriliyor...";
    if (isLoading) return "Ses hazırlanıyor...";
    if (isPlaying) return "Seslendiriliyor...";
    if (isPaused) return "Duraklatıldı.";

    if (mode === 'pdf' && pdfBase64) {
      return analyzedParts.length > 0 ? `${analyzedParts.length} bölüm bulundu.` : "PDF yüklendi, analiz bekleniyor.";
    }
    if (mode === 'translate' && analyzedParts.length > 0) {
      return `${analyzedParts.length} bölüm analiz edildi.`;
    }

    const currentTextLength = mode === 'tts' ? text.trim().length : (mode === 'en-tts' ? englishTtsText.trim().length : 0);
    if (currentTextLength > 0) return "Okumaya hazır.";

    return "Giriş bekleniyor.";
  };

  const switchMode = (newMode: AppMode) => {
    stopAudio();
    setMode(newMode);
    setAnalyzedParts([]);
    setSelectedPartIds(new Set());
    setShowExportOptions(false);
  };

  useEffect(() => {
    return () => stopAudio();
  }, [stopAudio]);

  const renderAnalyzedParts = () => (
    <div className="flex-grow flex flex-col space-y-4 animate-fade-in overflow-y-auto max-h-[65vh] pr-2 custom-scrollbar p-6">
      <div className="flex justify-between items-center mb-2 px-2">
        <div className="flex flex-col">
          <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Bölüm Seçimi</h3>
          <p className="text-[10px] text-indigo-500 font-bold">{selectedPartIds.size} / {analyzedParts.length} seçili</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (selectedPartIds.size === analyzedParts.length) setSelectedPartIds(new Set());
              else setSelectedPartIds(new Set(analyzedParts.map(p => p.id)));
            }}
            className="text-[10px] font-black text-slate-400 uppercase hover:text-indigo-600 transition-colors"
          >
            {selectedPartIds.size === analyzedParts.length ? 'Seçimi Kaldır' : 'Tümünü Seç'}
          </button>
          <span className="w-1 h-1 bg-slate-200 rounded-full"></span>
          <button onClick={() => setAnalyzedParts([])} className="text-[10px] font-black text-indigo-600 uppercase hover:underline">Metne Dön</button>
        </div>
      </div>
      {analyzedParts.map((part) => (
        <div
          key={part.id}
          onClick={() => togglePartSelection(part.id)}
          className={`p-6 rounded-3xl border-2 transition-all cursor-pointer flex items-start gap-4 ${selectedPartIds.has(part.id) ? 'border-indigo-500 bg-indigo-50 shadow-md translate-x-1' : 'border-slate-100 bg-white opacity-70 grayscale-[0.3]'}`}
        >
          <div className={`mt-1 w-6 h-6 rounded-full flex items-center justify-center text-white text-xs transition-all ${selectedPartIds.has(part.id) ? 'bg-indigo-600 scale-110' : 'bg-slate-200 shadow-inner'}`}>
            {selectedPartIds.has(part.id) ? <i className="fa-solid fa-check"></i> : null}
          </div>
          <div className="flex-1">
            <div className="flex justify-between items-center mb-2">
              <h4 className={`font-black uppercase tracking-tight transition-colors ${selectedPartIds.has(part.id) ? 'text-indigo-900' : 'text-slate-700'}`}>{part.title}</h4>
              {part.page && <span className="text-[10px] font-bold bg-slate-200 text-slate-500 px-2 py-0.5 rounded-full">SAYFA {part.page}</span>}
            </div>
            <p className="text-slate-500 text-sm line-clamp-2 italic leading-relaxed">"{part.content.substring(0, 180)}..."</p>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col items-center p-4 sm:p-8 bg-slate-50 transition-colors duration-500">
      <header className="w-full max-w-6xl mb-8 flex flex-col sm:flex-row items-center justify-between gap-4 animate-fade-in">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-indigo-600 rounded-2xl flex items-center justify-center text-white shadow-xl rotate-3">
            <i className="fa-solid fa-book-open-reader text-xl"></i>
          </div>
          <div>
            <h1 className="text-3xl font-black text-slate-800 tracking-tighter">Seslendir<span className="text-indigo-600">AI</span></h1>
            <p className="text-[10px] uppercase tracking-widest font-bold text-slate-400">PDF & Metin Profesyonel İşlemci</p>
          </div>
        </div>

        <div className="flex bg-slate-200/50 p-1 rounded-2xl shadow-inner border border-slate-300/30">
          <button onClick={() => switchMode('tts')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all ${mode === 'tts' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>TR Oku</button>
          <button onClick={() => switchMode('en-tts')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all ${mode === 'en-tts' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>EN Oku</button>
          <button onClick={() => switchMode('translate')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all ${mode === 'translate' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>Çeviri</button>
          <button onClick={() => switchMode('pdf')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all ${mode === 'pdf' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>PDF Araçları</button>
        </div>

        <div className="flex items-center gap-3">
          <button onClick={() => setShowAdmin(true)} className={`p-2 rounded-xl transition-all ${isAdmin ? 'text-indigo-600 bg-indigo-50' : 'text-slate-400 hover:text-slate-600'}`}>
            <ShieldCheck size={20} />
          </button>
          <button onClick={() => setShowSettings(true)} className="p-2 text-slate-400 hover:text-indigo-600 transition-all">
            <Settings size={20} />
          </button>
          <button onClick={() => setShowExportOptions(!showExportOptions)} className={`px-4 py-2 text-xs font-bold rounded-lg transition-all ${showExportOptions ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-indigo-600'}`}><i className="fa-solid fa-file-export mr-2"></i> Dışa Aktar</button>
          <button onClick={handleClear} className="px-4 py-2 text-xs font-bold text-slate-500 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all" disabled={isPlaying || isLoading || isTranslating || isProcessingPdf}><i className="fa-solid fa-trash-can mr-2"></i> Temizle</button>
        </div>
      </header>

      {showExportOptions && (
        <div className="w-full max-w-3xl mb-6 p-8 bg-white rounded-[2.5rem] shadow-2xl border border-indigo-50 animate-fade-in flex flex-col gap-6">
          <div className="flex flex-col sm:flex-row items-end gap-4 border-b border-slate-100 pb-6">
            <div className="flex-1 space-y-2">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Dosya Adı Belirle</label>
              <input
                type="text"
                value={exportFilename}
                onChange={(e) => setExportFilename(e.target.value)}
                className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 font-bold text-slate-700"
                placeholder="Dosya adını girin..."
              />
            </div>
            <div className="flex gap-2">
              <button onClick={() => setShowExportOptions(false)} className="px-6 py-4 bg-slate-100 text-slate-400 rounded-2xl font-black text-xs hover:bg-slate-200 transition-all">İptal</button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-4">
              <h4 className="text-[10px] font-black text-indigo-600 uppercase tracking-widest px-2">Metin Olarak Dışa Aktar (.txt)</h4>
              <div className="flex gap-2">
                <button onClick={() => downloadTextContent(false)} className="flex-1 px-4 py-4 bg-indigo-50 text-indigo-600 rounded-2xl font-black text-[11px] hover:bg-indigo-100 transition-all">Seçilenleri İndir</button>
                <button onClick={() => downloadTextContent(true)} className="flex-1 px-4 py-4 bg-slate-100 text-slate-700 rounded-2xl font-black text-[11px] hover:bg-slate-200 transition-all">Tümünü İndir</button>
              </div>
            </div>
            <div className="space-y-4">
              <h4 className="text-[10px] font-black text-green-600 uppercase tracking-widest px-2">Ses Olarak Dışa Aktar (.wav)</h4>
              <button
                onClick={handleDownloadAudio}
                disabled={isExportingAudio}
                className="w-full px-4 py-4 bg-green-600 text-white rounded-2xl font-black text-[11px] hover:bg-green-700 transition-all shadow-lg shadow-green-100 disabled:opacity-50"
              >
                {isExportingAudio ? <><i className="fa-solid fa-spinner animate-spin mr-2"></i> Ses Hazırlanıyor...</> : <><i className="fa-solid fa-microphone-lines mr-2"></i> Ses Dosyası İndir</>}
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="w-full max-w-7xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-8 space-y-6">
          <div className="glass-morphism rounded-[2.5rem] shadow-2xl overflow-hidden border border-white relative">
            <div className="bg-white/40 backdrop-blur-md px-8 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-2 h-2 rounded-full ${isLoading || isPlaying || isTranslating || isProcessingPdf || isExportingAudio ? 'bg-green-500 animate-pulse' : 'bg-slate-300'}`}></div>
                <span className="text-sm font-bold text-slate-600 uppercase tracking-tighter">
                  {mode === 'pdf' ? (analyzedParts.length > 0 ? 'PDF İçerik Analizi' : 'PDF Kaynağı') :
                    mode === 'translate' ? (analyzedParts.length > 0 ? 'Analiz Edilen Metin' : 'Çeviri Kaynağı') :
                      mode === 'tts' ? 'Türkçe Seslendirici' : 'English Reader'}
                </span>
              </div>
            </div>

            <div className="min-h-[60vh] flex flex-col">
              {mode === 'tts' && (
                <textarea className="w-full flex-grow p-10 bg-transparent focus:outline-none text-slate-700 leading-relaxed text-xl resize-none placeholder:text-slate-300 font-serif" placeholder="Türkçe metni buraya yapıştırın..." value={text} onChange={(e) => setText(e.target.value)} disabled={isPlaying || isLoading || isPaused} />
              )}
              {mode === 'en-tts' && (
                <textarea className="w-full flex-grow p-10 bg-transparent focus:outline-none text-slate-700 leading-relaxed text-xl resize-none placeholder:text-slate-300 font-serif" placeholder="Paste English text here..." value={englishTtsText} onChange={(e) => setEnglishTtsText(e.target.value)} disabled={isPlaying || isLoading || isPaused} />
              )}
              {mode === 'translate' && analyzedParts.length === 0 && (
                <textarea className="w-full flex-grow p-10 bg-transparent focus:outline-none text-slate-700 leading-relaxed text-xl resize-none placeholder:text-slate-300 font-serif" placeholder="Çevirmek istediğiniz İngilizce metni buraya yazın..." value={englishText} onChange={(e) => setEnglishText(e.target.value)} />
              )}
              {(mode === 'translate' || mode === 'pdf') && analyzedParts.length > 0 && renderAnalyzedParts()}

              {mode === 'pdf' && analyzedParts.length === 0 && (
                <div className="flex-grow flex flex-col p-6">
                  {!pdfBase64 ? (
                    <div className="flex-grow flex flex-col items-center justify-center text-center">
                      <div onClick={() => fileInputRef.current?.click()} className="w-full max-w-md p-12 border-4 border-dashed border-slate-200 rounded-[3rem] hover:border-indigo-400 hover:bg-indigo-50/30 transition-all cursor-pointer group">
                        <i className="fa-solid fa-file-pdf text-6xl text-slate-300 group-hover:text-indigo-500 mb-6 transition-colors"></i>
                        <p className="text-slate-500 font-bold">PDF Dosyasını Buraya Bırakın veya Seçin</p>
                        <p className="text-slate-400 text-xs mt-2 uppercase tracking-widest">Maksimum 20MB</p>
                        <input ref={fileInputRef} type="file" accept="application/pdf" className="hidden" onChange={handleFileUpload} />
                      </div>
                    </div>
                  ) : (
                    <div className="flex-grow flex flex-col items-center justify-center text-center space-y-8 animate-fade-in">
                      <div className="flex items-center gap-6 bg-indigo-50 p-8 rounded-[2rem] border border-indigo-100 shadow-inner">
                        <i className="fa-solid fa-file-pdf text-5xl text-indigo-600"></i>
                        <div className="text-left">
                          <p className="text-indigo-900 font-black text-xl truncate max-w-[300px]">{pdfFileName}</p>
                          <p className="text-indigo-400 text-sm font-bold">PDF Dosyası Analize Hazır</p>
                        </div>
                        <button onClick={() => setPdfBase64(null)} className="ml-auto w-10 h-10 rounded-full bg-white text-red-500 shadow-sm flex items-center justify-center hover:bg-red-50 transition-all"><i className="fa-solid fa-times"></i></button>
                      </div>
                      <button onClick={() => analyzeContent('pdf')} disabled={isProcessingPdf} className="py-6 px-12 rounded-3xl bg-indigo-600 text-white font-black hover:bg-indigo-700 transition-all shadow-xl disabled:opacity-50">
                        {isProcessingPdf ? <i className="fa-solid fa-spinner animate-spin mr-3"></i> : <i className="fa-solid fa-magnifying-glass-chart mr-3"></i>} PDF'i Analiz Et ve Bölümlere Ayır
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="absolute bottom-6 right-10 pointer-events-none">
              <div className="flex items-center gap-2 px-4 py-2 bg-white/60 backdrop-blur-sm border border-slate-100 rounded-full shadow-sm">
                <div className={`w-1.5 h-1.5 rounded-full ${isLoading || isTranslating || isProcessingPdf || isExportingAudio ? 'bg-indigo-500 animate-ping' : isPlaying ? 'bg-green-500 animate-pulse' : 'bg-slate-300'}`}></div>
                <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">{getStatusLabel()}</span>
              </div>
            </div>

            {(mode !== 'pdf' && (mode !== 'translate' || analyzedParts.length === 0)) && (isPlaying || isPaused || isLoading) && (
              <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex items-center gap-3 bg-white/90 backdrop-blur-xl p-3 rounded-3xl shadow-2xl border border-indigo-100 animate-slide-up">
                <button onClick={stopAudio} className="w-12 h-12 flex items-center justify-center rounded-2xl bg-slate-100 text-slate-600 hover:bg-red-50 transition-all"><i className="fa-solid fa-stop"></i></button>
                <button onClick={isPlaying ? pauseAudio : handleResume} className="w-16 h-16 flex items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-lg hover:scale-105 transition-all">
                  {isLoading ? <i className="fa-solid fa-spinner animate-spin"></i> : isPlaying ? <i className="fa-solid fa-pause"></i> : <i className="fa-solid fa-play ml-1"></i>}
                </button>
                <div className="px-4 py-2 border-l border-slate-100"><p className="text-[10px] font-black text-slate-400 uppercase">Bölüm</p><p className="text-sm font-bold text-indigo-600">{currentChunkIndex + 1} / {totalChunks}</p></div>
              </div>
            )}
          </div>

          {(mode === 'tts' || mode === 'en-tts') && !isPlaying && !isPaused && !isLoading && (
            <button onClick={handleStart} disabled={(mode === 'tts' ? !text.trim() : !englishTtsText.trim())} className={`w-full py-6 rounded-[2rem] font-black text-xl text-white shadow-2xl transition-all ${((mode === 'tts' ? !text.trim() : !englishTtsText.trim())) ? 'bg-slate-300' : 'bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98]'}`}>
              <i className="fa-solid fa-headphones-simple mr-3"></i>Dinlemeye Başla
            </button>
          )}

          {mode === 'translate' && analyzedParts.length === 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button onClick={handleTranslateAll} disabled={!englishText.trim() || isTranslating} className={`py-6 rounded-[2rem] font-black text-xl text-white shadow-2xl transition-all ${!englishText.trim() || isTranslating ? 'bg-slate-300' : 'bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98]'}`}>
                {isTranslating ? <i className="fa-solid fa-spinner animate-spin"></i> : <i className="fa-solid fa-wand-magic-sparkles mr-3"></i>} Hızlı Çevir ve Oku
              </button>
              <button onClick={() => analyzeContent('text')} disabled={!englishText.trim() || isProcessingPdf} className={`py-6 rounded-[2rem] font-black text-xl text-slate-700 bg-white border border-slate-200 shadow-xl transition-all hover:bg-slate-50 active:scale-[0.98] ${!englishText.trim() || isProcessingPdf ? 'opacity-50' : ''}`}>
                <i className="fa-solid fa-magnifying-glass-chart mr-3"></i> Metni Analiz Et
              </button>
            </div>
          )}

          {(mode === 'pdf' || mode === 'translate') && analyzedParts.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 animate-slide-up">
              <button
                onClick={() => processSelectedParts('read')}
                disabled={selectedPartIds.size === 0 || isTranslating}
                className={`py-6 px-8 rounded-3xl text-white font-black transition-all shadow-xl ${selectedPartIds.size === 0 ? 'bg-slate-300' : 'bg-slate-900 hover:bg-black active:scale-[0.98]'}`}
              >
                <i className="fa-solid fa-play mr-3"></i> Seçilileri Oku
              </button>
              <button
                onClick={() => processSelectedParts('translate')}
                disabled={selectedPartIds.size === 0 || isTranslating}
                className={`py-6 px-8 rounded-3xl text-white font-black transition-all shadow-xl ${selectedPartIds.size === 0 ? 'bg-slate-300' : 'bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98]'}`}
              >
                {isTranslating ? <i className="fa-solid fa-spinner animate-spin mr-3"></i> : <i className="fa-solid fa-language mr-3"></i>} Seçilileri Çevir ve Oku
              </button>
            </div>
          )}

          {error && <div className="p-5 rounded-3xl bg-red-50 border border-red-100 text-red-600 text-sm flex items-center gap-4 animate-fade-in"><i className="fa-solid fa-triangle-exclamation"></i><span className="font-bold">{error}</span></div>}
        </div>

        <div className="lg:col-span-4 space-y-6">
          <div className="bg-white rounded-[2rem] p-8 shadow-xl border border-slate-100">
            <h3 className="text-xs font-black uppercase tracking-[0.2em] text-slate-400 mb-6 flex items-center gap-3"><i className="fa-solid fa-gauge-high text-indigo-500"></i> Okuma Hızı</h3>
            <div className="grid grid-cols-4 gap-2">
              {[0.8, 1.0, 1.2, 1.5].map((val) => (
                <button key={val} onClick={() => setPlaybackSpeed(val)} className={`py-3 rounded-2xl border-2 transition-all font-black text-xs ${playbackSpeed === val ? 'border-indigo-500 bg-indigo-50 text-indigo-600' : 'border-slate-50 text-slate-400 hover:border-slate-200'}`}>{val}x</button>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-[2rem] p-8 shadow-xl border border-slate-100">
            <h3 className="text-xs font-black uppercase tracking-[0.2em] text-slate-400 mb-6 flex items-center gap-3"><i className="fa-solid fa-sliders text-indigo-500"></i> Ses Karakteri</h3>
            <div className="grid grid-cols-1 gap-3">
              {VOICES.map((voice) => (
                <button key={voice.id} onClick={() => setSelectedVoice(voice.id)} disabled={isPlaying || isLoading} className={`flex items-center gap-4 p-4 rounded-2xl border-2 transition-all text-left ${selectedVoice === voice.id ? 'border-indigo-500 bg-indigo-50/50 shadow-inner' : 'border-slate-50 opacity-60 hover:opacity-100 hover:border-slate-200'}`}>
                  <div className={`w-12 h-12 rounded-xl flex items-center justify-center transition-all ${selectedVoice === voice.id ? 'bg-indigo-600 text-white rotate-3 scale-110' : 'bg-slate-100 text-slate-400'}`}><i className={`fa-solid ${voice.gender === 'Male' ? 'fa-user-astronaut' : 'fa-user-ninja'}`}></i></div>
                  <div className="flex-1 text-sm font-black">{voice.name}<p className="text-[10px] text-slate-400 font-bold tracking-tight uppercase mt-0.5">{voice.description}</p></div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </main>

      <footer className="mt-16 text-slate-300 text-[10px] font-bold uppercase tracking-[0.3em] pb-12">SeslendirAI • Gemini 2.5 & 3 Pro Multimodal Professional Engine</footer>

      {/* Settings Drawer */}
      {showSettings && (
        <div className="fixed inset-0 z-[100] flex justify-end animate-fade-in">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={() => setShowSettings(false)}></div>
          <div className="relative w-full max-w-md bg-white h-full shadow-2xl flex flex-col animate-slide-left p-8">
            <div className="flex items-center justify-between mb-8">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-indigo-100 text-indigo-600 rounded-xl flex items-center justify-center">
                  <Settings size={20} />
                </div>
                <h2 className="text-xl font-black text-slate-800">Ayarlar</h2>
              </div>
              <button onClick={() => setShowSettings(false)} className="p-2 hover:bg-slate-100 rounded-lg transition-all text-slate-400">
                <X size={20} />
              </button>
            </div>

            <div className="space-y-8 flex-1 overflow-y-auto pr-2 custom-scrollbar">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400">API Anahtar Havuzun</h3>
                  <button onClick={() => testAllKeys('user')} className="text-[10px] font-bold text-indigo-600 hover:underline flex items-center gap-1">
                    <RefreshCw size={10} /> Tümünü Test Et
                  </button>
                </div>
                <div className="bg-slate-50 p-6 rounded-[2rem] border border-slate-100 space-y-4">
                  <p className="text-[11px] text-slate-500 leading-relaxed font-medium">
                    Kendi API anahtarlarını virgülle ayırarak ekleyebilirsin. Bu anahtarlar sadece senin tarayıcında saklanır.
                  </p>
                  <textarea
                    className="w-full h-32 p-4 bg-white border border-slate-200 rounded-2xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-xs font-mono"
                    placeholder="AIzaSy..., AIzaSy..."
                    value={userKeys.join(', ')}
                    onChange={(e) => saveUserKeys(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-4">
                <h3 className="text-xs font-black uppercase tracking-widest text-slate-400">Yardım & Dökümantasyon</h3>
                <div className="bg-indigo-50/50 p-6 rounded-[2rem] border border-indigo-100 space-y-4">
                  <div className="flex items-start gap-4">
                    <div className="p-2 bg-indigo-600 text-white rounded-lg"><Key size={16} /></div>
                    <div>
                      <h4 className="text-sm font-bold text-slate-800">Gemini API Anahtarı Nasıl Alınır?</h4>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        Google AI Studio üzerinden ücretsiz anahtar alabilirsin.
                      </p>
                      <a href="https://aistudio.google.com/app/apikey" target="_blank" className="text-[10px] font-bold text-indigo-600 mt-2 inline-block hover:underline">Google AI Studio →</a>
                    </div>
                  </div>
                </div>
              </div>

              {userKeys.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400">Aktif Anahtarlar</h3>
                  <div className="space-y-2">
                    {userKeys.map((key, idx) => (
                      <div key={idx} className="group relative flex items-center justify-between p-3 bg-white border border-slate-100 rounded-xl hover:border-indigo-200 transition-all shadow-sm">
                        <div className="flex items-center gap-3">
                          <div className={`w-2 h-2 rounded-full ${testResults[key]?.status === 'success' ? 'bg-teal-500' : testResults[key]?.status === 'error' ? 'bg-red-500' : 'bg-slate-300'}`}></div>
                          <span className="text-[10px] font-mono text-slate-400">{key.substring(0, 8)}...{key.substring(key.length - 4)}</span>
                        </div>
                        {testResults[key]?.error && (
                          <div className="absolute bottom-full left-0 mb-2 invisible group-hover:visible w-full p-2 bg-slate-900 text-[10px] text-white rounded-lg shadow-xl z-10 font-medium">
                            {testResults[key].error}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Admin Panel Modal */}
      {showAdmin && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 animate-fade-in">
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-md" onClick={() => setShowAdmin(false)}></div>
          <div className="relative w-full max-w-2xl bg-white rounded-[3rem] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            {!isAdmin ? (
              <div className="p-12 flex flex-col items-center text-center space-y-6">
                <div className="w-20 h-20 bg-indigo-50 text-indigo-600 rounded-[2rem] flex items-center justify-center shadow-inner">
                  <Lock size={40} />
                </div>
                <div className="space-y-2">
                  <h2 className="text-2xl font-black text-slate-800">Yönetici Girişi</h2>
                  <p className="text-sm text-slate-500 font-medium tracking-tight">Sistem anahtarlarını yönetmek için şifre girin.</p>
                </div>
                <div className="w-full max-w-xs space-y-4">
                  <input
                    type="password"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAdminLogin()}
                    className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-center font-bold"
                    placeholder="••••••••"
                  />
                  <button onClick={handleAdminLogin} className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-black hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-100">
                    Giriş Yap
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col overflow-hidden h-full">
                <div className="px-8 py-6 bg-slate-50 border-b border-slate-100 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-3">
                    <ShieldCheck className="text-indigo-600" />
                    <h2 className="text-lg font-black text-slate-800 uppercase tracking-tight">Yönetici Paneli</h2>
                  </div>
                  <button onClick={handleLogout} className="text-xs font-bold text-red-500 hover:bg-red-50 px-3 py-2 rounded-lg transition-all flex items-center gap-2">
                    <LogOut size={14} /> Çıkış Yap
                  </button>
                </div>
                <div className="flex-1 p-8 space-y-8 overflow-y-auto custom-scrollbar min-h-0">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="bg-white p-6 rounded-[2rem] border border-slate-100 shadow-sm flex flex-col gap-2">
                      <div className="w-10 h-10 bg-teal-50 text-teal-600 rounded-xl flex items-center justify-center"><Activity size={20} /></div>
                      <div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Sistem Durumu</p>
                        <p className="text-lg font-black text-slate-800">AKTİF</p>
                      </div>
                    </div>
                    <div className="bg-white p-6 rounded-[2rem] border border-slate-100 shadow-sm flex flex-col gap-2">
                      <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center"><Database size={20} /></div>
                      <div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Sistem Anahtarı</p>
                        <p className="text-lg font-black text-slate-800">{systemKeys.length} Adet</p>
                      </div>
                    </div>
                    <div className="bg-white p-6 rounded-[2rem] border border-slate-100 shadow-sm flex flex-col gap-2">
                      <div className="w-10 h-10 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center"><Cpu size={20} /></div>
                      <div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Kullanım (Bugün)</p>
                        <p className="text-lg font-black text-slate-800">1.2k İstek</p>
                      </div>
                    </div>
                  </div>

                  {/* Usage Chart Mockup */}
                  <div className="bg-slate-50 p-8 rounded-[2.5rem] border border-slate-100 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400">Haftalık Yoğunluk</h3>
                      <div className="flex gap-2">
                        <div className="w-2 h-2 rounded-full bg-indigo-200"></div>
                        <div className="w-2 h-2 rounded-full bg-indigo-400"></div>
                        <div className="w-2 h-2 rounded-full bg-indigo-600"></div>
                      </div>
                    </div>
                    <div className="flex items-end justify-between h-32 gap-2 px-2">
                      {[40, 70, 45, 90, 65, 80, 50].map((h, i) => (
                        <div key={i} className="flex-1 bg-indigo-500 rounded-t-xl hover:bg-indigo-600 transition-all cursor-pointer relative group" style={{ height: `${h}%` }}>
                          <div className="absolute -top-8 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-[8px] font-bold py-1 px-2 rounded opacity-0 group-hover:opacity-100 transition-opacity">
                            {h}%
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-between px-2 text-[8px] font-black text-slate-300 uppercase tracking-tighter">
                      <span>Pzt</span><span>Sal</span><span>Çar</span><span>Per</span><span>Cum</span><span>Cmt</span><span>Paz</span>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400">Sistem Anahtarları (Environment)</h3>
                      <button onClick={() => testAllKeys('system')} className="px-3 py-1.5 bg-indigo-100 text-indigo-600 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-indigo-200 transition-all flex items-center gap-2">
                        <RefreshCw size={12} /> Test Et
                      </button>
                    </div>
                    <div className="space-y-4">
                      {systemKeys.map((key, idx) => (
                        <div key={`${key}-${idx}`} className="group relative flex items-center justify-between p-4 bg-slate-50 border border-slate-100 rounded-2xl">
                          <div className="flex items-center gap-4">
                            <span className="text-[10px] font-black text-slate-300 w-4">#{(idx + 1).toString().padStart(2, '0')}</span>
                            <div className={`w-2 h-2 rounded-full ${testResults[key]?.status === 'success' ? 'bg-teal-500' : testResults[key]?.status === 'error' ? 'bg-red-500' : 'bg-slate-300'}`}></div>
                            <span className="text-xs font-mono text-slate-600">{key.substring(0, 15)}...{key.substring(key.length - 10)}</span>
                          </div>
                          {testResults[key]?.error && (
                            <div className="absolute top-1/2 -content-y-1/2 right-12 invisible group-hover:visible w-64 p-3 bg-slate-900 text-[10px] text-white rounded-xl shadow-2xl z-20 font-medium">
                              {testResults[key].error}
                            </div>
                          )}
                          <div className="text-[10px] font-bold text-slate-400">
                            {testResults[key]?.status === 'pending' ? <Loader2 size={12} className="animate-spin" /> :
                              testResults[key]?.status === 'success' ? <CheckCircle2 size={14} className="text-teal-500" /> :
                                testResults[key]?.status === 'error' ? <AlertCircle size={14} className="text-red-500" /> : 'Bekliyor'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Enhanced Status Indicator */}
      <div className="fixed bottom-6 right-6 z-50 animate-fade-in group">
        <div className={`
          flex items-center gap-3 px-4 py-2.5 rounded-2xl backdrop-blur-md border shadow-lg transition-all duration-500
          ${aiStatus === 'loading' ? 'bg-blue-50/80 border-blue-200 text-blue-700' :
            aiStatus === 'success' ? 'bg-teal-50/80 border-teal-200 text-teal-700' :
              aiStatus === 'error' ? 'bg-red-50/80 border-red-200 text-red-700' :
                'bg-white/60 border-white/40 text-slate-500'}
        `}>
          <div className="relative">
            <Cpu className={`w-5 h-5 ${aiStatus === 'loading' ? 'animate-pulse' : ''}`} />
            {aiStatus === 'loading' && <Loader2 className="w-3 h-3 absolute -top-1 -right-1 animate-spin" />}
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-60">
              AI Durumu {aiKeyAttempt ? `(${aiKeyAttempt.poolLabel}: ${aiKeyAttempt.current}/${aiKeyAttempt.total})` : ''}
            </span>
            <div className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-xs font-semibold">
                {aiStatus === 'idle' && 'Beklemede'}
                {aiStatus === 'loading' && 'Bağlanıyor...'}
                {aiStatus === 'success' && 'Aktif'}
                {aiStatus === 'error' && 'Hata Oluştu'}
              </span>
              {aiStatus === 'success' && <CheckCircle2 size={12} />}
              {aiStatus === 'error' && <AlertCircle size={12} />}
            </div>
            {aiStatus === 'error' && aiErrorDetail && (
              <span className="text-[9px] font-bold text-red-500 mt-0.5 max-w-[150px] truncate" title={aiErrorDetail}>
                {aiErrorDetail}
              </span>
            )}
          </div>
        </div>
      </div>

      <style dangerouslySetInnerHTML={{
        __html: `
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        .animate-fade-in { animation: fadeIn 0.4s ease-out forwards; }
        @keyframes slideUp { from { opacity: 0; transform: translate(-50%, 20px); } to { opacity: 1; transform: translate(-50%, 0); } }
        .animate-slide-up { animation: slideUp 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        @keyframes slideLeft { from { opacity: 0; transform: translateX(100px); } to { opacity: 1; transform: translateX(0); } }
        .animate-slide-left { animation: slideLeft 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
        .custom-scrollbar::-webkit-scrollbar { width: 6px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #cbd5e1; }
      `}} />
    </div>
  );
};

export default App;