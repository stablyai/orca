import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import {
  WHISPER_FILE_MODEL_ID,
  type WhisperModelFileChoice
} from '../../shared/speech/models/whisper-model-file'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import type { SttService } from './stt-service'

type WhisperModelFileStore = {
  getSettings: () => { voice?: VoiceSettings }
  updateSettings: (
    updates: { voice: VoiceSettings },
    options?: { notifyListeners?: boolean }
  ) => unknown
}

/** The voice settings a renderer write carries, with the stored file in place of the renderer's. */
export function withStoredWhisperModelFile(
  update: VoiceSettings,
  stored: VoiceSettings | undefined
): VoiceSettings {
  const next = { ...update }
  delete next.whisperModelFile
  delete next.whisperModelFileLanguages
  if (stored?.whisperModelFile !== undefined) {
    next.whisperModelFile = stored.whisperModelFile
  }
  if (stored?.whisperModelFileLanguages !== undefined) {
    next.whisperModelFileLanguages = stored.whisperModelFileLanguages
  }
  return next
}

// Each pick and each Forget takes a new number; a pick saves only if nothing came after it.
let latestFileIntent = 0

/** Forget calls this so a pick still loading can't bring the forgotten file back. */
export function revokePendingWhisperModelFileChoices(): void {
  latestFileIntent += 1
}

/**
 * Saves a picked Whisper file and selects it, but only once the engine loaded it; a file that fails
 * leaves the model in use and its file untouched. A model the user picked during the load stays
 * selected, and the file is only saved.
 */
export async function chooseWhisperModelFile(
  store: WhisperModelFileStore,
  sttService: Pick<SttService, 'probeWhisperModelFile'>,
  path: string
): Promise<WhisperModelFileChoice> {
  const intent = ++latestFileIntent
  const voice = store.getSettings().voice ?? getDefaultVoiceSettings()
  const probe = await sttService.probeWhisperModelFile(path)
  if ('reason' in probe) {
    return { status: 'error', ...probe }
  }
  if (intent !== latestFileIntent) {
    return { status: 'canceled' }
  }
  // Re-read: settings may have changed during the seconds the load took.
  const latest = store.getSettings().voice ?? getDefaultVoiceSettings()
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
