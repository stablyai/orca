import type { SecretAtRestProtection } from '../../../shared/secure-storage/secret-at-rest-protection'
import type { SonioxRegion } from '../../../shared/speech/soniox-region'
import type { DictationCleanupResult } from '../../../shared/speech/dictation/dictation-cleanup'
import type {
  DictationContext,
  OpenAiCompatibleSpeechProvider,
  OpenAiCompatibleSpeechProviderSummary,
  SpeechErrorEvent,
  SpeechLifecycleEvent,
  SpeechModelManifest,
  SpeechModelState,
  SpeechPendingEvent,
  SpeechTranscriptEvent
} from '../../../shared/speech/speech-types'

export type SpeechApi = {
  getCatalog: () => Promise<SpeechModelManifest[]>
  getModelStates: () => Promise<SpeechModelState[]>
  getOpenAiApiKeyStatus: () => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
  }>
  saveOpenAiApiKey: (apiKey: string) => Promise<{ configured: boolean }>
  clearOpenAiApiKey: () => Promise<{ configured: boolean }>
  getSonioxApiKeyStatus: () => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
    /** The region the saved key belongs to; null without a readable key. */
    region: SonioxRegion | null
  }>
  /** Verified against, and afterwards sent only to, the region's Soniox host. */
  saveSonioxApiKey: (
    apiKey: string,
    region: SonioxRegion
  ) => Promise<{
    configured: boolean
    protection: SecretAtRestProtection | null
    region: SonioxRegion
  }>
  clearSonioxApiKey: () => Promise<{ configured: boolean; protection: null; region: null }>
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
  /** Absent in the paired web client: its host cleans up inside `speech.dictation.finish`. */
  cleanUpDictation?: (
    text: string,
    context: DictationContext | undefined,
    requestId: string
  ) => Promise<DictationCleanupResult>
  cancelDictationCleanup?: (requestId: string) => Promise<void>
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
