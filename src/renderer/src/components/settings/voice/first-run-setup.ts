import type { SpeechModelManifest, VoiceSettings } from '#shared/speech/speech-types'
import { startSpeechModelDownload } from './speech-model-download'
import {
  handleVoiceDictationToggle,
  voiceDictationPermissionToasts
} from './voice-dictation-toggle'

type SetupOptions = {
  readVoice: () => VoiceSettings
  updateVoice: (updates: Partial<VoiceSettings>) => void | Promise<void>
  refresh: () => void
  markSeen: Parameters<typeof handleVoiceDictationToggle>[0]['markFeatureTipsSeen']
  modelId?: string
  catalog?: SpeechModelManifest[]
  setPending?: (pending: boolean) => void
}

export async function setUpVoice(options: SetupOptions): Promise<void> {
  options.setPending?.(true)
  try {
    await selectAndEnableVoice(options)
  } finally {
    options.setPending?.(false)
  }
}

async function selectAndEnableVoice({
  readVoice,
  updateVoice,
  refresh,
  markSeen,
  modelId,
  catalog
}: SetupOptions): Promise<void> {
  const initial = readVoice()
  const selection = modelId || initial.sttModel
  const recommendation = selection
    ? Promise.resolve(selection)
    : (catalog ? Promise.resolve(catalog) : window.api.speech.getCatalog('setup'))
        .then((models) => models.find((model) => model.recommended)?.id)
        .catch(() => undefined)

  const download = recommendation.then((id) => {
    if (id && (modelId || !initial.sttModel) && readVoice().sttModel === initial.sttModel) {
      startSpeechModelDownload(id, refresh)
    }
    return id
  })
  let enabled = initial.enabled
  if (!enabled) {
    await handleVoiceDictationToggle({
      voiceEnabled: false,
      markFeatureTipsSeen: markSeen,
      requestMicrophonePermission: () =>
        window.api.developerPermissions.request({ id: 'microphone' }),
      updateVoiceSettings: (updates) => {
        enabled = updates.enabled === true
      },
      ...voiceDictationPermissionToasts
    })
  }
  const id = await download
  const current = readVoice()
  // A manual choice or a toggle while the prompt was open wins.
  if (id && current.sttModel === initial.sttModel && current.enabled === initial.enabled) {
    await updateVoice({ sttModel: id, enabled })
  }
}
