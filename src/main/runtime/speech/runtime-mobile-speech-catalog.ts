import type { VoiceSettings } from '../../../shared/speech/speech-types'
import { stopAfterSilenceSeconds } from '../../../shared/speech/dictation/dictation-silence-stop'
import type {
  RuntimeSpeechModelSummary,
  RuntimeSpeechSetupState
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import {
  DICTATION_LANGUAGE_AUTO,
  DICTATION_LANGUAGE_TRADITIONAL_CHINESE
} from '../../../shared/speech/models/dictation-language'
import { dictationShortcutModeSettings } from '../../../shared/speech/dictation/dictation-shortcut-mode'
import {
  getCatalogModel,
  isLocalSpeechModel,
  SPEECH_MODEL_CATALOG
} from '../../speech/model-catalog'
import { speechModelRatingLanguage } from '../../../shared/speech/models/speech-model-quality'
import { isOfferedSpeechModel } from '../../../shared/speech/models/speech-model-retirement'
import {
  favorsAccurateSpeechModel,
  suggestSpeechModel
} from '../../../shared/speech/models/speech-model-suggestion'
import { getSpeechModelManager, getSpeechSttService } from '../../speech/speech-runtime-service'
import {
  assertTeamAllowsCloudVoice,
  isCloudVoiceBlockedByTeam
} from '../../speech/voice-team-policy'
import { hasLocalSpeechRecognizer } from '../../speech/stt-worker-paths'
import {
  deleteLocalSpeechModel,
  getSpeechModelDeletionErrorCode
} from '../../speech/speech-model-deletion'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { hostDictationTerms } from './runtime-dictation-terms'
import {
  clearOpenAiSpeechApiKey,
  getOpenAiSpeechApiKeyProtection,
  hasOpenAiSpeechApiKey
} from '../../speech/openai-api-key-store'
import { saveVerifiedOpenAiSpeechApiKey } from '../../speech/openai-api-key-verification'
import {
  clearDeepgramSpeechApiKey,
  getDeepgramSpeechApiKeyProtection,
  hasDeepgramSpeechApiKey
} from '../../speech/deepgram-api-key-store'
import { saveVerifiedDeepgramSpeechApiKey } from '../../speech/deepgram-transcription-client'
import type { SecretAtRestProtection } from '../../../shared/secure-storage/secret-at-rest-protection'

export type SpeechKeyStatus = {
  configured: boolean
  protection: SecretAtRestProtection | null
}

// The catalog default keeps the tag while it hears the language; otherwise the tag goes to one that does.
function recommendedSpeechModelId(
  voice: VoiceSettings,
  locale: string | undefined
): string | undefined {
  const language = speechModelRatingLanguage(voice.dictationLanguage, locale)
  const catalogDefault = SPEECH_MODEL_CATALOG.find((manifest) => manifest.recommended)
  if (language === undefined || catalogDefault?.languages.includes(language)) {
    return catalogDefault?.id
  }
  return suggestSpeechModel(SPEECH_MODEL_CATALOG, language, {
    favorAccuracy: favorsAccurateSpeechModel(process, voice.speechGpu)
  })?.id
}

// Each language is named in itself, so the list reads the same whatever language the phone shows.
function languageName(code: string): string {
  const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1)
}

function languageChoices(
  voice: VoiceSettings
): Pick<RuntimeSpeechSetupState, 'dictationLanguage' | 'dictationLanguages'> {
  const codes = getCatalogModel(voice.sttModel)?.dictationLanguages
  return {
    dictationLanguage: voice.dictationLanguage || DICTATION_LANGUAGE_AUTO,
    ...(codes
      ? {
          dictationLanguages: [
            ...codes,
            ...(codes.includes('zh') ? [DICTATION_LANGUAGE_TRADITIONAL_CHINESE] : [])
          ]
            .map((code) => ({ code, name: languageName(code) }))
            .sort((a, b) => a.name.localeCompare(b.name))
        }
      : {})
  }
}

export class RuntimeMobileSpeechCatalog {
  constructor(private readonly getStore: () => RuntimeStore | null) {}

  /** `worktreeId` picks the repo terms a phone recognizing on its own spells with. */
  async list({
    worktreeId,
    locale,
    namesDeepgramKey
  }: {
    worktreeId?: string
    locale?: string
    namesDeepgramKey?: boolean
  } = {}): Promise<RuntimeSpeechSetupState> {
    const store = this.requireStore()
    const voice = store.getSettings().voice ?? getDefaultVoiceSettings()
    const states = await getSpeechModelManager(store).getModelStates({
      setup: voice.sttModel ?? ''
    })
    const stateById = new Map(states.map((state) => [state.id, state]))
    const cloudBlocked = isCloudVoiceBlockedByTeam()
    // Omit unsupported status variants; older phones could treat them as pickable models.
    const runnable = SPEECH_MODEL_CATALOG.filter(
      (manifest) =>
        isOfferedSpeechModel(manifest) &&
        (isLocalSpeechModel(manifest) ? hasLocalSpeechRecognizer() : !cloudBlocked) &&
        // Phones offer an unready cloud row as "add an OpenAI key", which can't set this one up.
        // Older phones would ask for an OpenAI key on an unready Deepgram row.
        ((manifest.provider !== 'openai-compatible' &&
          (manifest.provider !== 'deepgram' || namesDeepgramKey === true)) ||
          stateById.get(manifest.id)?.status === 'ready')
    )
    const recommendedId = recommendedSpeechModelId(voice, locale)
    const models: RuntimeSpeechModelSummary[] = runnable.map((manifest) => {
      const state = stateById.get(manifest.id)
      return {
        id: manifest.id,
        label: manifest.label,
        // Older phones know only these two; every cloud provider transcribes on this host.
        provider: isLocalSpeechModel(manifest) ? 'local' : 'openai',
        sizeBytes: manifest.sizeBytes ?? null,
        recommended: manifest.id === recommendedId,
        status: state?.status ?? 'not-downloaded',
        ...(state?.restoring ? { restoring: true } : {}),
        progress: state?.progress ?? null
      }
    })
    return {
      enabled: voice.enabled === true,
      selectedModelId: voice.sttModel ?? '',
      dictationMode: voice.dictationMode === 'hold' ? 'hold' : 'toggle',
      dictationHoldToRecord: voice.dictationHoldToRecord !== false,
      removeFillerWords: voice.removeFillerWords !== false,
      stopAfterSilenceSeconds: stopAfterSilenceSeconds(voice),
      // The phone has no Whisper prompt to bias, and its text pass would only join the name; keeping the
      // hint out also spares a phone page from before hints, which would treat the name as a full term.
      dictationTerms: hostDictationTerms(store, worktreeId).filter((entry) => !entry.hint),
      ...languageChoices(voice),
      ...(getCatalogModel(voice.sttModel)?.provider === 'deepgram'
        ? {
            deepgram: {
              smartFormat: voice.deepgramSmartFormat !== false,
              profanityFilter: voice.deepgramProfanityFilter === true
            }
          }
        : {}),
      models
    }
  }

  async download(modelId: string): Promise<{ started: true }> {
    const store = this.requireStore()
    const manifest = getCatalogModel(modelId)
    if (!manifest || !isLocalSpeechModel(manifest) || !hasLocalSpeechRecognizer()) {
      throw new Error('voice_model_not_downloadable')
    }
    const manager = getSpeechModelManager(store)
    if (manager.isModelDownloadBlocked(modelId)) {
      throw new Error('voice_model_in_use')
    }
    void manager
      .downloadModel(modelId)
      .catch((err) =>
        console.error('[runtime] mobile speech model download failed', { modelId, err })
      )
    return { started: true }
  }

  async delete(
    modelId: string,
    locale?: string,
    namesDeepgramKey?: boolean
  ): Promise<RuntimeSpeechSetupState> {
    const store = this.requireWritableStore()
    try {
      await deleteLocalSpeechModel({
        store: {
          getSettings: () => store.getSettings(),
          updateSettings: (updates, options) => store.updateSettings?.(updates, options)
        },
        modelManager: getSpeechModelManager(store),
        sttService: getSpeechSttService(store),
        modelId
      })
    } catch (error) {
      throw new Error(getSpeechModelDeletionErrorCode(error) ?? 'voice_model_delete_failed')
    }
    return this.list({ locale, namesDeepgramKey })
  }

  async configure(params: {
    enabled?: boolean
    modelId?: string
    dictationMode?: 'toggle' | 'hold'
    dictationHoldToRecord?: boolean
    dictationLanguage?: string
    removeFillerWords?: boolean
    deepgramSmartFormat?: boolean
    deepgramProfanityFilter?: boolean
    locale?: string
    namesDeepgramKey?: boolean
  }): Promise<RuntimeSpeechSetupState> {
    const store = this.requireWritableStore()
    const current = store.getSettings().voice ?? getDefaultVoiceSettings()
    if (params.modelId !== undefined && params.modelId !== '') {
      const manifest = getCatalogModel(params.modelId)
      if (!manifest || !isOfferedSpeechModel(manifest)) {
        throw new Error('voice_model_unknown')
      }
      if (!isLocalSpeechModel(manifest)) {
        assertTeamAllowsCloudVoice()
      }
    }
    const nextVoice: VoiceSettings = {
      ...current,
      ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
      ...(params.modelId !== undefined ? { sttModel: params.modelId } : {}),
      ...(params.dictationLanguage !== undefined
        ? { dictationLanguage: params.dictationLanguage }
        : {}),
      ...(params.removeFillerWords !== undefined
        ? { removeFillerWords: params.removeFillerWords }
        : {}),
      ...(params.deepgramSmartFormat !== undefined
        ? { deepgramSmartFormat: params.deepgramSmartFormat }
        : {}),
      ...(params.deepgramProfanityFilter !== undefined
        ? { deepgramProfanityFilter: params.deepgramProfanityFilter }
        : {}),
      ...(params.dictationMode !== undefined ? { dictationMode: params.dictationMode } : {}),
      ...(params.dictationHoldToRecord !== undefined
        ? { dictationHoldToRecord: params.dictationHoldToRecord }
        : // A phone without Auto that picks Hold leaves no hold-to-record behind for a later Toggle.
          params.dictationMode === 'hold'
          ? dictationShortcutModeSettings('hold')
          : {})
    }
    store.updateSettings?.({ voice: nextVoice }, { notifyListeners: true })
    return this.list({ locale: params.locale, namesDeepgramKey: params.namesDeepgramKey })
  }

  /** Set cloud dictation keys over RPC for headless hosts without Settings; seal with the transcribing host's secret store. */
  async openAiKeyStatus(): Promise<SpeechKeyStatus> {
    return {
      configured: await hasOpenAiSpeechApiKey(),
      protection: await getOpenAiSpeechApiKeyProtection()
    }
  }

  async setOpenAiKey(apiKey: string): Promise<SpeechKeyStatus> {
    await saveVerifiedOpenAiSpeechApiKey(apiKey)
    return this.openAiKeyStatus()
  }

  async clearOpenAiKey(): Promise<SpeechKeyStatus> {
    await clearOpenAiSpeechApiKey()
    return this.openAiKeyStatus()
  }

  async deepgramKeyStatus(): Promise<SpeechKeyStatus> {
    return {
      configured: await hasDeepgramSpeechApiKey(),
      protection: await getDeepgramSpeechApiKeyProtection()
    }
  }

  async setDeepgramKey(apiKey: string): Promise<SpeechKeyStatus> {
    await saveVerifiedDeepgramSpeechApiKey(apiKey)
    return this.deepgramKeyStatus()
  }

  async clearDeepgramKey(): Promise<SpeechKeyStatus> {
    await clearDeepgramSpeechApiKey()
    return this.deepgramKeyStatus()
  }

  private requireStore(): RuntimeStore {
    const store = this.getStore()
    if (!store) {
      throw new Error('voice_dictation_unavailable')
    }
    return store
  }

  private requireWritableStore(): RuntimeStore {
    const store = this.requireStore()
    if (!store.getSettings || !store.updateSettings) {
      throw new Error('voice_dictation_unavailable')
    }
    return store
  }
}
