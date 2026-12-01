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
 * language; a file that fails leaves the model in use and its file untouched.
 */
export async function chooseWhisperModelFile(
  store: WhisperModelFileStore,
  sttService: Pick<SttService, 'probeWhisperModelFile'>,
  path: string
): Promise<WhisperModelFileChoice> {
  const manifest = getCatalogModel(WHISPER_FILE_MODEL_ID)
  const voice = store.getSettings().voice ?? getDefaultVoiceSettings()
  const language = manifest ? engineDictationLanguage(manifest, voice.dictationLanguage) : undefined
  const failure = await sttService.probeWhisperModelFile(path, language)
  if (failure) {
    return { status: 'error', ...failure }
  }
  // Re-read: settings may have changed during the seconds the load took.
  const latest = store.getSettings().voice ?? getDefaultVoiceSettings()
  store.updateSettings(
    { voice: { ...latest, whisperModelFile: path, sttModel: WHISPER_FILE_MODEL_ID } },
    { notifyListeners: true }
  )
  return { status: 'ok', path }
}
