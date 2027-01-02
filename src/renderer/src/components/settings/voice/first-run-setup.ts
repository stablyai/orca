import type { SpeechModelManifest as Model, VoiceSettings } from '#shared/speech/speech-types'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  loadSetupCatalog,
  recommendedLocalModel,
  speechCatalogKey
} from '../../dictation/speech-setup-catalog'
import { startSpeechModelDownload } from './speech-model-download'
import {
  handleVoiceDictationToggle,
  voiceDictationPermissionToasts
} from './voice-dictation-toggle'
import { isSpeechModelDownloading } from './voice-speech-model-rows'

export { recommendedLocalModel, speechCatalogKey }

type FirstRunOptions = {
  markFeatureTipsSeen?: Parameters<typeof handleVoiceDictationToggle>[0]['markFeatureTipsSeen']
  readVoice: () => VoiceSettings
  updateVoiceSettings: (patch: Partial<VoiceSettings>) => void | Promise<void>
  refreshModelStates: () => void
  loadCatalog?: (key: string) => Promise<Model[]>
  readUiLanguage?: () => string | undefined
  downloadId?: string
  setPermissionPending?: (pending: boolean) => void
  isMounted?: () => boolean
  isSuperseded?: () => boolean
  notifyPermissionGranted?: () => void
}

export function createSpeechCatalogLoader(): (key: string) => Promise<Model[]> {
  let current: { key: string; promise: Promise<Model[]> } | undefined
  return (key) => {
    if (current?.key === key) {
      return current.promise
    }
    const promise = loadSetupCatalog(key)
    current = { key, promise }
    void promise.catch(() => {
      if (current?.promise === promise) {
        current = undefined
      }
    })
    return promise
  }
}

export const keptOrSaved = (typed: string | null, saved?: string): string => typed ?? saved ?? ''

export const nextCloudModel = (
  current: string,
  previous: string,
  pending: string | null
): Partial<VoiceSettings> => (pending && current === previous ? { sttModel: pending } : {})

export const clearRemovedCloudModel = (
  current: string,
  catalog: readonly Model[] | null,
  provider: Model['provider']
): Partial<VoiceSettings> =>
  catalog?.find((m) => m.id === current)?.provider === provider ? { sttModel: '' } : {}

export async function setUpDictation(options: FirstRunOptions): Promise<void> {
  const { readVoice, updateVoiceSettings, downloadId, refreshModelStates } = options
  const initial = readVoice()
  const { sttModel, enabled } = initial
  const key = speechCatalogKey(initial, options.readUiLanguage?.())
  const isCurrent = (expected: string): boolean => {
    const voice = readVoice()
    return (
      (options.isMounted?.() ?? true) &&
      !options.isSuperseded?.() &&
      voice.sttModel === expected &&
      speechCatalogKey(voice, options.readUiLanguage?.()) === key
    )
  }

  if (downloadId && sttModel && downloadId !== sttModel) {
    startSpeechModelDownload(downloadId, refreshModelStates)
    return
  }

  options.setPermissionPending?.(true)
  try {
    let modelId = downloadId || sttModel
    if (downloadId) {
      startSpeechModelDownload(downloadId, refreshModelStates)
    } else {
      const catalog = await (options.loadCatalog?.(key) ??
        window.api.speech.getCatalog({ recommend: !sttModel }))
      if (!isCurrent(sttModel)) {
        return
      }
      const model = sttModel
        ? catalog.find((entry) => entry.id === sttModel)
        : recommendedLocalModel(catalog)
      if (!model) {
        throw new Error('No speech model available')
      }
      modelId = model.id
      if (model.provider === 'local') {
        const states = await window.api.speech.getModelStates({ setup: modelId })
        if (!isCurrent(sttModel)) {
          return
        }
        const state = states.find((entry) => entry.id === modelId)
        if (
          state?.status !== 'ready' &&
          !state?.restoring &&
          !isSpeechModelDownloading(state) &&
          (!sttModel || state?.status === 'not-downloaded' || state?.needsUpdate)
        ) {
          startSpeechModelDownload(modelId, refreshModelStates)
        }
      }
    }
    if (!sttModel) {
      await updateVoiceSettings({ sttModel: modelId })
    }
    if ((!enabled || !sttModel) && isCurrent(modelId)) {
      await handleVoiceDictationToggle({
        voiceEnabled: false,
        markFeatureTipsSeen: options.markFeatureTipsSeen ?? (() => {}),
        updateVoiceSettings: (patch) => {
          if (isCurrent(modelId)) {
            void updateVoiceSettings(patch)
          }
        },
        requestMicrophonePermission: () =>
          window.api.developerPermissions.request({ id: 'microphone' }),
        notifyPermissionGranted: () => {
          if (isCurrent(modelId)) {
            options.notifyPermissionGranted?.()
          }
        },
        ...voiceDictationPermissionToasts
      })
    }
  } catch {
    toast.error(translate('components.settings.voice.setupFailed', 'Could not set up dictation.'))
  } finally {
    if (options.isMounted?.() ?? true) {
      options.setPermissionPending?.(false)
    }
  }
}
