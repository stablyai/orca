import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import type { DictationCleanupResult } from '#shared/speech/dictation/dictation-cleanup'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  DictationContext,
  OpenAiCompatibleSpeechProvider,
  OpenAiCompatibleSpeechProviderSummary,
  ReadAloudAudioEvent,
  ReadAloudLanguage,
  ReadAloudVoice,
  SpeechAudioPortMessage,
  SpeechErrorEvent,
  SpeechLifecycleEvent,
  SpeechModelManifest,
  SpeechModelState,
  SpeechPendingEvent,
  SpeechTranscriptEvent
} from '#shared/speech/speech-types'
import type { PreloadApi } from '../../api-types'

// On-device sessions get a port to the speech process, so their audio skips main.
const audioPorts = new Map<string, MessagePort>()

async function readAloud(
  language: ReadAloudLanguage,
  text: string,
  onSamples: (samples: Uint8Array) => void
): Promise<boolean> {
  const readingId = crypto.randomUUID()
  const listener = (_event: Electron.IpcRendererEvent, data: ReadAloudAudioEvent): void => {
    if (data.readingId === readingId) {
      onSamples(data.samples)
    }
  }
  const unsubscribe = subscribeToIpc('speech:readAloudAudio', listener)
  try {
    return await ipcRenderer.invoke('speech:readAloud', language, text, readingId)
  } finally {
    unsubscribe()
  }
}

export const speechApi = {
  getCatalog: (options?: { recommend?: boolean }): Promise<SpeechModelManifest[]> =>
    ipcRenderer.invoke('speech:getCatalog', options),
  getModelStates: (request?: string | { setup: string }): Promise<SpeechModelState[]> =>
    ipcRenderer.invoke('speech:getModelStates', request),
  getOpenAiApiKeyStatus: (): Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
  }> => ipcRenderer.invoke('speech:getOpenAiApiKeyStatus'),
  saveOpenAiApiKey: (apiKey: string): Promise<{ configured: boolean }> =>
    ipcRenderer.invoke('speech:saveOpenAiApiKey', apiKey),
  clearOpenAiApiKey: (): Promise<{ configured: boolean }> =>
    ipcRenderer.invoke('speech:clearOpenAiApiKey'),
  getOpenAiCompatibleProvider: (): Promise<OpenAiCompatibleSpeechProviderSummary | null> =>
    ipcRenderer.invoke('speech:getOpenAiCompatibleProvider'),
  saveOpenAiCompatibleProvider: (provider: OpenAiCompatibleSpeechProvider): Promise<void> =>
    ipcRenderer.invoke('speech:saveOpenAiCompatibleProvider', provider),
  clearOpenAiCompatibleProvider: (): Promise<void> =>
    ipcRenderer.invoke('speech:clearOpenAiCompatibleProvider'),
  downloadModel: (modelId: string): Promise<void> =>
    ipcRenderer.invoke('speech:downloadModel', modelId),
  cancelDownload: (modelId: string): Promise<void> =>
    ipcRenderer.invoke('speech:cancelDownload', modelId),
  deleteModel: (modelId: string): Promise<void> =>
    ipcRenderer.invoke('speech:deleteModel', modelId),
  startDictation: async (
    modelId: string,
    context: DictationContext | undefined,
    sessionId: string
  ): Promise<void> => {
    const { port1, port2 } = new MessageChannel()
    // Sent ahead of the start on the same pipe, so main holds it when the start lands.
    ipcRenderer.postMessage('speech:audioPort', sessionId, [port2])
    let directAudio = false
    try {
      const result: { directAudio?: boolean } | undefined = await ipcRenderer.invoke(
        'speech:startDictation',
        modelId,
        context,
        sessionId
      )
      directAudio = result?.directAudio === true
    } finally {
      if (directAudio) {
        audioPorts.set(sessionId, port1)
      } else {
        port1.close()
      }
    }
  },
  feedAudio: (
    samples: Float32Array,
    sampleRate: number,
    sessionId = 'desktop'
  ): Promise<boolean> => {
    const port = audioPorts.get(sessionId)
    if (port) {
      port.postMessage({ type: 'feed', samples, sampleRate } satisfies SpeechAudioPortMessage)
      // Only cloud sessions have an upload cap, and they never get a port.
      return Promise.resolve(false)
    }
    // A byte view preserves sample bytes across the contextBridge/IPC boundary.
    return ipcRenderer.invoke(
      'speech:feedAudio',
      new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
      sampleRate,
      sessionId
    )
  },
  stopDictation: (sessionId = 'desktop'): Promise<void> => {
    const port = audioPorts.get(sessionId)
    if (port) {
      audioPorts.delete(sessionId)
      // The speech process finishes the stream only after this, so the last frames land.
      port.postMessage({ type: 'end' } satisfies SpeechAudioPortMessage)
      port.close()
    }
    return ipcRenderer.invoke('speech:stopDictation', sessionId)
  },
  cancelDictation: (sessionId: string): Promise<void> => {
    audioPorts.get(sessionId)?.close()
    audioPorts.delete(sessionId)
    return ipcRenderer.invoke('speech:cancelDictation', sessionId)
  },
  cleanUpDictation: (
    text: string,
    context: DictationContext | undefined,
    requestId: string
  ): Promise<DictationCleanupResult> =>
    ipcRenderer.invoke('speech:cleanUpDictation', { text, context, requestId }),
  cancelDictationCleanup: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('speech:cancelDictationCleanup', requestId),

  getReadAloudVoices: (): Promise<ReadAloudVoice[]> =>
    ipcRenderer.invoke('speech:getReadAloudVoices'),
  // Pocket TTS has no Windows on Arm build.
  readAloud: process.platform === 'win32' && process.arch === 'arm64' ? undefined : readAloud,
  stopReadAloud: (): Promise<void> => ipcRenderer.invoke('speech:stopReadAloud'),

  onPartialTranscript: (callback: (data: SpeechTranscriptEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechTranscriptEvent): void =>
      callback(data)
    return subscribeToIpc('speech:partial', listener)
  },
  onFinalTranscript: (callback: (data: SpeechTranscriptEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechTranscriptEvent): void =>
      callback(data)
    return subscribeToIpc('speech:final', listener)
  },
  onSpeechPending: (callback: (data: SpeechPendingEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechPendingEvent): void =>
      callback(data)
    return subscribeToIpc('speech:pending', listener)
  },
  onDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { modelId: string; progress: number }
    ): void => callback(data)
    return subscribeToIpc('speech:downloadProgress', listener)
  },
  onReady: (callback: (data: SpeechLifecycleEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechLifecycleEvent): void =>
      callback(data)
    return subscribeToIpc('speech:ready', listener)
  },
  onStopped: (callback: (data: SpeechLifecycleEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechLifecycleEvent): void =>
      callback(data)
    return subscribeToIpc('speech:stopped', listener)
  },
  onError: (callback: (data: SpeechErrorEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: SpeechErrorEvent): void =>
      callback(data)
    return subscribeToIpc('speech:error', listener)
  }
} satisfies PreloadApi['speech']
