import type { SecretAtRestProtection } from '#shared/secure-storage/secret-at-rest-protection'
import type { DictationCleanupResult } from '#shared/speech/dictation/dictation-cleanup'
import type {
  DictationContext,
  OpenAiCompatibleSpeechProvider,
  OpenAiCompatibleSpeechProviderSummary,
  ReadAloudLanguage,
  ReadAloudVoice,
  SpeechErrorEvent,
  SpeechLifecycleEvent,
  SpeechModelManifest,
  SpeechModelState,
  SpeechPendingEvent,
  SpeechTranscriptEvent
} from '#shared/speech/speech-types'

export type SpeechApi = {
  getCatalog: (options?: { recommend?: boolean }) => Promise<SpeechModelManifest[]>
  getModelStates: (request?: string | { setup: string }) => Promise<SpeechModelState[]>
  getOpenAiApiKeyStatus: () => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
  }>
  saveOpenAiApiKey: (apiKey: string) => Promise<{ configured: boolean }>
  clearOpenAiApiKey: () => Promise<{ configured: boolean }>
  /** Never returns the saved key. */
  getOpenAiCompatibleProvider: () => Promise<OpenAiCompatibleSpeechProviderSummary | null>
  /** A blank key keeps the saved one while the base URL is unchanged. */
  saveOpenAiCompatibleProvider: (provider: OpenAiCompatibleSpeechProvider) => Promise<void>
  clearOpenAiCompatibleProvider: () => Promise<void>
  downloadModel: (modelId: string) => Promise<void>
  cancelDownload: (modelId: string) => Promise<void>
  deleteModel: (modelId: string) => Promise<void>
  startDictation: (
    modelId: string,
    context: DictationContext | undefined,
    sessionId: string
  ) => Promise<void>
  /** Resolves true when this chunk filled a cloud session's upload cap. */
  feedAudio: (samples: Float32Array, sampleRate: number, sessionId?: string) => Promise<boolean>
  stopDictation: (sessionId?: string) => Promise<void>
  /** Drops the session's audio and any text it hasn't returned yet, without transcribing the rest. */
  cancelDictation: (sessionId: string) => Promise<void>
  /** Keeps this computer's display on while recording; absent in the paired web client. */
  setScreenAwake?: (recording: boolean) => void
  /** Absent in the paired web client: its host cleans up inside `speech.dictation.finish`. */
  cleanUpDictation?: (
    text: string,
    context: DictationContext | undefined,
    requestId: string
  ) => Promise<DictationCleanupResult>
  cancelDictationCleanup?: (requestId: string) => Promise<void>
  getReadAloudVoices?: () => Promise<ReadAloudVoice[]>
  /** Streams 16-bit mono 24 kHz samples; resolves false when stopped. Absent on Windows on Arm. */
  readAloud?: (
    language: ReadAloudLanguage,
    text: string,
    onSamples: (samples: Uint8Array) => void
  ) => Promise<boolean>
  stopReadAloud?: () => Promise<void>
  onPartialTranscript: (callback: (data: SpeechTranscriptEvent) => void) => () => void
  onFinalTranscript: (callback: (data: SpeechTranscriptEvent) => void) => () => void
  onSpeechPending: (callback: (data: SpeechPendingEvent) => void) => () => void
  onDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void
  ) => () => void
  onReady: (callback: (data: SpeechLifecycleEvent) => void) => () => void
  onStopped: (callback: (data: SpeechLifecycleEvent) => void) => () => void
  onError: (callback: (data: SpeechErrorEvent) => void) => () => void
}
