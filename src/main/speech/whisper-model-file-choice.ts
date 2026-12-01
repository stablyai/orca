import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import {
  WHISPER_FILE_MODEL_ID,
  type WhisperModelFileChoice
} from '../../shared/speech/models/whisper-model-file'
import { engineDictationLanguage } from '../../shared/speech/models/dictation-language'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { getCatalogModel } from './model-catalog'
import type { SttService } from './stt-service'

type WhisperModelFileStore = {
  getSettings: () => { voice?: VoiceSettings }
  updateSettings: (
    updates: { voice: VoiceSettings },
    options?: { notifyListeners?: boolean }
  ) => unknown
}

/**
 * Saves a picked Whisper file and selects it, but only once the engine loaded it for the dictation
 * language; a file that fails leaves the model in use and its file untouched. A model the user
 * picked during the load stays selected, and the file is only saved.
 */
export async function chooseWhisperModelFile(
  store: WhisperModelFileStore,
  sttService: Pick<SttService, 'probeWhisperModelFile'>,
  path: string
): Promise<WhisperModelFileChoice> {
  const manifest = getCatalogModel(WHISPER_FILE_MODEL_ID)
  const voice = store.getSettings().voice ?? getDefaultVoiceSettings()
  const language = manifest ? engineDictationLanguage(manifest, voice.dictationLanguage) : undefined
  const probe = await sttService.probeWhisperModelFile(path, language)
  if ('reason' in probe) {
    return { status: 'error', ...probe }
  }
  // Re-read: settings may have changed during the seconds the load took, the language too.
  const latest = store.getSettings().voice ?? getDefaultVoiceSettings()
  const latestLanguage = manifest
    ? engineDictationLanguage(manifest, latest.dictationLanguage)
    : undefined
  if (latestLanguage && !probe.languages.includes(latestLanguage)) {
    return { status: 'error', reason: 'language', language: latestLanguage }
  }
  store.updateSettings(
    {
      voice: {
        ...latest,
        whisperModelFile: path,
        whisperModelFileLanguages: [...probe.languages],
        sttModel: latest.sttModel === voice.sttModel ? WHISPER_FILE_MODEL_ID : latest.sttModel
      }
    },
    { notifyListeners: true }
  )
  return { status: 'ok', path }
}
