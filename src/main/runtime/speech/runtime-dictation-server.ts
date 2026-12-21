import type {
  DictationServerSetResult,
  DictationServerStatus
} from '../../../shared/speech/dictation-server-params'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { SPEECH_MODEL_CATALOG } from '../../speech/model-catalog'
import {
  clearOpenAiCompatibleSpeechProvider,
  getOpenAiCompatibleSpeechProviderProtection,
  hasOpenAiCompatibleSpeechProvider,
  openAiCompatibleSpeechProviderEnvelopeFile,
  summarizeOpenAiCompatibleSpeechProvider
} from '../../speech/openai-compatible-speech-provider-store'
import { saveVerifiedOpenAiCompatibleSpeechProvider } from '../../speech/openai-api-key-verification'
import {
  isSavedCredentialSealed,
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable,
  type SavedCredentialUnreadable
} from '../../credentials/saved-credential-readability'

function openAiCompatibleModelId(): string | undefined {
  return SPEECH_MODEL_CATALOG.find((model) => model.provider === 'openai-compatible')?.id
}

function voiceOf(store: RuntimeStore): VoiceSettings {
  return store.getSettings().voice ?? getDefaultVoiceSettings()
}

/** Headless hosts often have no secret store, where another app's seal reads as merely unreadable. */
async function dictationServerUnreadable(): Promise<SavedCredentialUnreadable | undefined> {
  const file = openAiCompatibleSpeechProviderEnvelopeFile()
  const unreadable = await savedCredentialUnreadable(file)
  return unreadable === 'unreadable' && (await isSavedCredentialSealed(file))
    ? 'sealed-elsewhere'
    : unreadable
}

export async function getDictationServerStatus(
  store: RuntimeStore
): Promise<DictationServerStatus> {
  const voice = voiceOf(store)
  const empty = {
    configured: false,
    unreadable: null,
    baseUrl: null,
    model: null,
    hasApiKey: false,
    protection: null,
    inUse: voice.sttModel === openAiCompatibleModelId(),
    dictationEnabled: voice.enabled === true
  }
  if (!(await hasOpenAiCompatibleSpeechProvider())) {
    return empty
  }
  const unreadable = await dictationServerUnreadable()
  if (unreadable) {
    return { ...empty, configured: true, unreadable }
  }
  const summary = await summarizeOpenAiCompatibleSpeechProvider()
  if (!summary) {
    return empty
  }
  return {
    ...empty,
    configured: true,
    ...summary,
    protection: await getOpenAiCompatibleSpeechProviderProtection()
  }
}

/** Saves like the desktop dialog, then selects the provider and turns dictation on; the store must be writable. */
export async function setDictationServer(
  store: RuntimeStore,
  input: { baseUrl: string; model: string; apiKey?: string }
): Promise<DictationServerSetResult> {
  // Overwriting another app's seal would silently break its dictation and drop its key.
  if ((await dictationServerUnreadable()) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('dictation server')
  }
  const { reachable } = await saveVerifiedOpenAiCompatibleSpeechProvider({
    baseUrl: input.baseUrl,
    model: input.model,
    apiKey: input.apiKey ?? ''
  })
  const modelId = openAiCompatibleModelId()
  const voice = voiceOf(store)
  // Headless hosts have no switch of their own, and the phone's Voice screen reaches only one paired host.
  const turnedDictationOn = voice.enabled !== true
  if (modelId && (voice.sttModel !== modelId || turnedDictationOn)) {
    store.updateSettings?.(
      { voice: { ...voice, sttModel: modelId, enabled: true } },
      { notifyListeners: true }
    )
  }
  return {
    ...(await getDictationServerStatus(store)),
    reachable,
    turnedDictationOn: Boolean(modelId) && turnedDictationOn
  }
}

/** Mirrors the desktop's Remove, so dictation is never left on a deleted provider. */
export async function clearDictationServer(store: RuntimeStore): Promise<DictationServerStatus> {
  await clearOpenAiCompatibleSpeechProvider()
  const voice = voiceOf(store)
  if (voice.sttModel === openAiCompatibleModelId()) {
    store.updateSettings?.({ voice: { ...voice, sttModel: '' } }, { notifyListeners: true })
  }
  return getDictationServerStatus(store)
}
