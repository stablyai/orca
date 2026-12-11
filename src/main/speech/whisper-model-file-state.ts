import { access } from 'node:fs/promises'
import {
  WHISPER_FILE_MODEL_ID,
  WHISPER_MODEL_FILE_MISSING_ERROR
} from '../../shared/speech/models/whisper-model-file'
import type { SpeechModelState } from '../../shared/speech/speech-types'

/** Ready while the chosen file is there; a moved file keeps its setting so Settings can name it. */
export async function whisperModelFileState(file: string | undefined): Promise<SpeechModelState> {
  if (!file) {
    return { id: WHISPER_FILE_MODEL_ID, status: 'not-downloaded' }
  }
  const present = await access(file).then(
    () => true,
    () => false
  )
  return present
    ? { id: WHISPER_FILE_MODEL_ID, status: 'ready' }
    : { id: WHISPER_FILE_MODEL_ID, status: 'error', error: WHISPER_MODEL_FILE_MISSING_ERROR }
}
