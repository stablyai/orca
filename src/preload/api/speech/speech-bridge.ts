import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import type { DictationCleanupResult } from '#shared/speech/dictation/dictation-cleanup'
import { ipcRenderer } from 'electron'
import { coreIpc, invokeDocument, subscribeCore } from '../core-ipc'
import {
  backendUsageTransport,
  onStream,
  dispatchStream,
  documentIpcEnabled,
  sendStream
} from '../../usage/backend-port-client'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import { STT_WORKER_EXITED_ERROR } from '#shared/speech/dictation/host-dictation-error-messages'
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
import { SpeechReplay } from './speech-replay'
import type { PreloadApi } from '../../api-types'

// On-device sessions get a port to the speech process, so their audio skips main.
const audioPorts = new Map<string, MessagePort>()

type Recording = {
  replay?: SpeechReplay
  earlyReplay?: { generation: string; samples: number }
  port: MessagePort
  ready: boolean
  sealed: boolean
  off?: () => void
  remainingCloudSamples?: number
}
const recordings = new Map<string, Recording>()
function retire(sessionId: string, run = recordings.get(sessionId)): void {
  if (run && recordings.get(sessionId) === run) {
    recordings.delete(sessionId)
    run.off?.()
    run.replay = undefined
    run.port.close()
    audioPorts.delete(sessionId)
  }
}
if (documentIpcEnabled) {
  backendUsageTransport.onConnectionChanged((connected) => {
    if (!connected) {
      const lost = Array.from(recordings)
      for (const [sessionId, run] of lost) {
        retire(sessionId, run)
      }
      for (const [sessionId, run] of lost) {
        if (run.ready) {
          dispatchStream('speech:error', [{ sessionId, error: STT_WORKER_EXITED_ERROR }])
          // Skip synthetic stopped if a listener synchronously started a replacement on the same id.
          if (!recordings.has(sessionId)) {
            dispatchStream('speech:stopped', [{ sessionId }])
          }
        }
      }
    }
  })
}

function failReplay(sessionId: string, run: Recording): void {
  if (recordings.get(sessionId) === run) {
    retire(sessionId, run)
    void coreIpc.invoke('speech:cancelDictation', sessionId).catch(() => {})
    dispatchStream('speech:error', [{ sessionId, error: STT_WORKER_EXITED_ERROR }])
  }
}

function replaceAudio(
  sessionId: string,
  run: Recording,
  position: { generation: string; samples: number }
): void {
  const replay = run.replay
  if (!replay || replay.generation !== position.generation) {
    return
  }
  run.replay = undefined
  run.port.close()
  const { port1, port2 } = new MessageChannel()
  run.port = port1
  if (!replay.trim(position.samples)) {
    port2.close()
    failReplay(sessionId, run)
    return
  }
  void invokeDocument('speech:replaceAudio', [sessionId, replay.generation], port2).catch(() => {
    port2.close()
    failReplay(sessionId, run)
  })
  for (const feed of replay.feeds) {
    port1.postMessage(feed)
  }
  if (run.sealed) {
    port1.postMessage({ type: 'end' } satisfies SpeechAudioPortMessage)
    port1.close()
  } else {
    audioPorts.set(sessionId, port1)
  }
}

function watchRecording(sessionId: string, run: Recording): () => void {
  const progress = (args: unknown): void => {
    if (
      !Array.isArray(args) ||
      args[0]?.sessionId !== sessionId ||
      !run.replay ||
      args[1]?.generation !== run.replay.generation
    ) {
      return
    }
    if (!run.replay.trim(args[1].samples)) {
      failReplay(sessionId, run)
    } else {
      run.replay.checkStall()
    }
  }
  const off = [
    onStream('speech:final', progress),
    onStream('speech:coverage', progress),
    onStream('speech:replay', (args) => {
      if (Array.isArray(args) && args[0]?.sessionId === sessionId) {
        if (run.ready) {
          replaceAudio(sessionId, run, args[1])
        } else {
          run.earlyReplay = args[1]
        }
      }
    })
  ]
  return () => off.forEach((unsubscribe) => unsubscribe())
}

async function readAloud(
  language: ReadAloudLanguage,
  text: string,
  onSamples: (samples: Uint8Array) => void
): Promise<boolean> {
  const readingId = crypto.randomUUID()
  const unsubscribe = subscribeCore<ReadAloudAudioEvent>('speech:readAloudAudio', (data) => {
    if (data.readingId === readingId) {
      onSamples(data.samples)
    }
  })
  try {
    return await coreIpc.invoke('speech:readAloud', language, text, readingId)
  } finally {
    unsubscribe()
  }
}

export const speechApi = {
  getCatalog: (options?: { recommend?: boolean }): Promise<SpeechModelManifest[]> =>
    coreIpc.invoke('speech:getCatalog', options),
  getModelStates: (request?: string | { setup: string }): Promise<SpeechModelState[]> =>
    coreIpc.invoke('speech:getModelStates', request),
  getOpenAiApiKeyStatus: (): Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
  }> => coreIpc.invoke('speech:getOpenAiApiKeyStatus'),
  saveOpenAiApiKey: (apiKey: string): Promise<{ configured: boolean }> =>
    coreIpc.invoke('speech:saveOpenAiApiKey', apiKey),
  clearOpenAiApiKey: (): Promise<{ configured: boolean }> =>
    coreIpc.invoke('speech:clearOpenAiApiKey'),
  getOpenAiCompatibleProvider: (): Promise<OpenAiCompatibleSpeechProviderSummary | null> =>
    coreIpc.invoke('speech:getOpenAiCompatibleProvider'),
  saveOpenAiCompatibleProvider: (provider: OpenAiCompatibleSpeechProvider): Promise<void> =>
    coreIpc.invoke('speech:saveOpenAiCompatibleProvider', provider),
  clearOpenAiCompatibleProvider: (): Promise<void> =>
    coreIpc.invoke('speech:clearOpenAiCompatibleProvider'),
  downloadModel: (modelId: string): Promise<void> =>
    coreIpc.invoke('speech:downloadModel', modelId),
  cancelDownload: (modelId: string): Promise<void> =>
    coreIpc.invoke('speech:cancelDownload', modelId),
  deleteModel: (modelId: string): Promise<void> => coreIpc.invoke('speech:deleteModel', modelId),
  startDictation: async (
    modelId: string,
    context: DictationContext | undefined,
    sessionId: string
  ): Promise<void> => {
    if (documentIpcEnabled) {
      if (recordings.has(sessionId)) {
        throw new Error('dictation_canceled')
      }
      const { port1, port2 } = new MessageChannel()
      const run: Recording = {
        port: port1,
        ready: false,
        sealed: false
      }
      run.off = watchRecording(sessionId, run)
      recordings.set(sessionId, run)
      try {
        const result = await invokeDocument(
          'speech:startDictation',
          [modelId, context, sessionId],
          port2
        )
        if (recordings.get(sessionId) !== run) {
          throw new Error('dictation_canceled')
        }
        run.ready = true
        if (
          result &&
          typeof result === 'object' &&
          'directAudio' in result &&
          result.directAudio === true
        ) {
          if (
            'generation' in result &&
            typeof result.generation === 'string' &&
            'stallSeconds' in result &&
            typeof result.stallSeconds === 'number'
          ) {
            run.replay = new SpeechReplay(
              result.generation,
              result.stallSeconds,
              (generation, decoded) => {
                if (
                  !sendStream({
                    t: 'speech',
                    c: 'speech:audioBehind',
                    p: [sessionId, generation, decoded]
                  })
                ) {
                  failReplay(sessionId, run)
                }
              }
            )
          }
          audioPorts.set(sessionId, port1)
          if (run.earlyReplay) {
            replaceAudio(sessionId, run, run.earlyReplay)
          }
        } else {
          port1.close()
          if (
            result &&
            typeof result === 'object' &&
            'cloudSampleLimit' in result &&
            typeof result.cloudSampleLimit === 'number'
          ) {
            run.remainingCloudSamples = result.cloudSampleLimit
          }
        }
      } catch (error) {
        port2.close()
        retire(sessionId, run)
        throw error
      }
      return
    }
    if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
      await coreIpc.invoke('speech:startDictation', modelId, context, sessionId)
      return
    }
    const { port1, port2 } = new MessageChannel()
    // Sent ahead of the start on the same pipe, so main holds it when the start lands.
    ipcRenderer.postMessage('speech:audioPort', sessionId, [port2])
    let directAudio = false
    try {
      const result: { directAudio?: boolean } | undefined = await coreIpc.invoke(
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
      const feed = { type: 'feed', samples, sampleRate } satisfies SpeechAudioPortMessage
      port.postMessage(feed)
      if (documentIpcEnabled) {
        recordings.get(sessionId)?.replay?.append(feed)
      }
      // Only cloud sessions have an upload cap, and they never get a port.
      return Promise.resolve(false)
    }
    // A byte view preserves sample bytes across the contextBridge/IPC boundary.
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
    if (documentIpcEnabled) {
      const run = recordings.get(sessionId)
      if (!run?.ready || run.sealed) {
        return Promise.resolve(false)
      }
      if (!sendStream({ t: 'speech', c: 'speech:feedAudio', p: [bytes, sampleRate, sessionId] })) {
        retire(sessionId, run)
        dispatchStream('speech:error', [{ sessionId, error: STT_WORKER_EXITED_ERROR }])
      } else if (run.remainingCloudSamples !== undefined) {
        // The document stream accepts only 16 kHz PCM, so this is also the upload sample count.
        run.remainingCloudSamples -= samples.length
        if (run.remainingCloudSamples <= 0) {
          run.sealed = true
          return Promise.resolve(true)
        }
      }
      return Promise.resolve(false)
    }
    return coreIpc.invoke('speech:feedAudio', bytes, sampleRate, sessionId)
  },
  stopDictation: (sessionId = 'desktop'): Promise<void> => {
    const port = audioPorts.get(sessionId)
    if (port) {
      audioPorts.delete(sessionId)
      // The speech process finishes the stream only after this, so the last frames land.
      port.postMessage({ type: 'end' } satisfies SpeechAudioPortMessage)
      port.close()
    }
    const run = recordings.get(sessionId)
    if (documentIpcEnabled && !run) {
      return Promise.resolve()
    }
    if (run) {
      run.sealed = true
    }
    return coreIpc.invoke('speech:stopDictation', sessionId).finally(() => {
      if (run) {
        retire(sessionId, run)
      }
    })
  },
  cancelDictation: (sessionId: string): Promise<void> => {
    const active = recordings.has(sessionId)
    retire(sessionId)
    audioPorts.get(sessionId)?.close()
    audioPorts.delete(sessionId)
    if (documentIpcEnabled && !active) {
      return Promise.resolve()
    }
    return coreIpc.invoke('speech:cancelDictation', sessionId)
  },
  setScreenAwake: (recording: boolean): void => ipcRenderer.send('speech:screenAwake', recording),
  cleanUpDictation: (
    text: string,
    context: DictationContext | undefined,
    requestId: string
  ): Promise<DictationCleanupResult> =>
    coreIpc.invoke('speech:cleanUpDictation', { text, context, requestId }),
  cancelDictationCleanup: (requestId: string): Promise<void> =>
    coreIpc.invoke('speech:cancelDictationCleanup', requestId),

  getReadAloudVoices: (): Promise<ReadAloudVoice[]> => coreIpc.invoke('speech:getReadAloudVoices'),
  // Pocket TTS has no Windows on Arm build.
  readAloud: process.platform === 'win32' && process.arch === 'arm64' ? undefined : readAloud,
  stopReadAloud: (): Promise<void> => coreIpc.invoke('speech:stopReadAloud'),

  onPartialTranscript: (callback: (data: SpeechTranscriptEvent) => void) =>
    subscribeCore('speech:partial', callback),
  onFinalTranscript: (callback: (data: SpeechTranscriptEvent) => void) =>
    subscribeCore('speech:final', callback),
  onSpeechPending: (callback: (data: SpeechPendingEvent) => void) =>
    subscribeCore('speech:pending', callback),
  onDownloadProgress: (callback: (data: { modelId: string; progress: number }) => void) =>
    subscribeCore('speech:downloadProgress', callback),
  onReady: (callback: (data: SpeechLifecycleEvent) => void) =>
    subscribeCore('speech:ready', callback),
  onStopped: (callback: (data: SpeechLifecycleEvent) => void) =>
    subscribeCore<SpeechLifecycleEvent>('speech:stopped', (data) => {
      retire(data.sessionId)
      callback(data)
    }),
  onError: (callback: (data: SpeechErrorEvent) => void) =>
    subscribeCore<SpeechErrorEvent>('speech:error', (data) => {
      retire(data.sessionId)
      callback(data)
    })
} satisfies PreloadApi['speech']
