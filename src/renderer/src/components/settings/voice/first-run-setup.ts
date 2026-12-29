import type {
  SpeechModelManifest as Model,
  SpeechModelState,
  VoiceSettings
} from '#shared/speech/speech-types'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { startSpeechModelDownload } from './speech-model-download'
import {
  handleVoiceDictationToggle,
  voiceDictationPermissionToasts
} from './voice-dictation-toggle'
import { isSpeechModelDownloading } from './voice-speech-model-rows'

type FirstRunOptions = {
  markFeatureTipsSeen?: Parameters<typeof handleVoiceDictationToggle>[0]['markFeatureTipsSeen']
  readVoice: () => VoiceSettings
  updateVoiceSettings: (patch: Partial<VoiceSettings>) => void | Promise<void>
  refreshModelStates: () => void
  catalog?: Model[] | null
  modelStates?: SpeechModelState[]
  downloadId?: string
  setPermissionPending?: (pending: boolean) => void
  isMounted?: () => boolean
  notifyPermissionGranted?: () => void
}

export function recommendedLocalModel(catalog: Model[]): Model | undefined {
  return catalog.find((model) => model.provider === 'local' && model.recommended)
}

export async function setUpDictation(options: FirstRunOptions): Promise<void> {
  const { readVoice, updateVoiceSettings, downloadId, refreshModelStates } = options
  options.setPermissionPending?.(true)
  try {
    const initial = readVoice()
    if (downloadId && initial.sttModel) {
      startSpeechModelDownload(downloadId, refreshModelStates)
      if (initial.sttModel !== downloadId) {
        return
      }
    }
    const modelId =
      initial.sttModel ||
      downloadId ||
      recommendedLocalModel(
        options.catalog ?? (await window.api.speech.getCatalog({ recommend: true }))
      )?.id
    if (!modelId) {
      throw new Error('No local speech model available')
    }
    if (!initial.sttModel) {
      const states = options.modelStates ?? (await window.api.speech.getModelStates())
      if (readVoice().sttModel) {
        return
      }
      const state = states.find((item) => item.id === modelId)
      if (state?.status !== 'ready' && !state?.restoring && !isSpeechModelDownloading(state)) {
        startSpeechModelDownload(modelId, refreshModelStates)
      }
      await updateVoiceSettings({ sttModel: modelId })
    }
    if (!initial.enabled || !initial.sttModel) {
      await handleVoiceDictationToggle({
        voiceEnabled: false,
        markFeatureTipsSeen: options.markFeatureTipsSeen ?? (() => {}),
        updateVoiceSettings: (patch) => {
          const current = readVoice().sttModel
          if (!current || current === modelId) {
            void updateVoiceSettings({ ...patch, sttModel: modelId })
          }
        },
        requestMicrophonePermission: () =>
          window.api.developerPermissions.request({ id: 'microphone' }),
        notifyPermissionGranted: options.notifyPermissionGranted,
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
