import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import type { DictationCleanupResult } from '#shared/speech/dictation/dictation-cleanup'
import { ipcRenderer } from 'electron'
import { coreIpc, invokeDocument, subscribeCore } from '../core-ipc'
import {
  backendUsageTransport,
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

type Recording = {
  port: MessagePort
  ready: boolean
  sealed: boolean
  remainingCloudSamples?: number
}
const recordings = new Map<string, Recording>()
function retire(sessionId: string, run = recordings.get(sessionId)): void {
  if (run && recordings.get(sessionId) === run) {
    recordings.delete(sessionId)
    run.port.close()
    audioPorts.delete(sessionId)
  }
}
if (documentIpcEnabled) {
  backendUsageTransport.onConnectionChanged((connected) => {
    if (!connected) {
      for (const [sessionId, run] of recordings) {
        retire(sessionId, run)
        if (run.ready) {
          dispatchStream('speech:error', [{ sessionId, error: STT_WORKER_EXITED_ERROR }])
        }
      }
    }
  })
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
          audioPorts.set(sessionId, port1)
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
      port.postMessage({ type: 'feed', samples, sampleRate } satisfies SpeechAudioPortMessage)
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
    retire(sessionId)
    audioPorts.get(sessionId)?.close()
    audioPorts.delete(sessionId)
    return coreIpc.invoke('speech:cancelDictation', sessionId)
  },
  cleanUpDictation: (
    text: string,
    context: DictationContext | undefined,
    requestId: string
  ): Promise<DictationCleanupResult> =>
    coreIpc.invoke('speech:cleanUpDictation', { text, context, requestId }),
  cancelDictationCleanup: (requestId: string): Promise<void> =>
    coreIpc.invoke('speech:cancelDictationCleanup', requestId),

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
