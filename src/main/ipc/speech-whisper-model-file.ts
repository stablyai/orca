import { BrowserWindow, dialog } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { getSpeechSttService } from '../speech/speech-runtime-service'
import { chooseWhisperModelFile } from '../speech/whisper-model-file-choice'
import {
  WHISPER_MODEL_FILE_EXTENSIONS,
  type WhisperModelFileChoice
} from '../../shared/speech/models/whisper-model-file'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

/** Main opens the picker, so only a file the user picked is ever loaded and saved. */
export function registerWhisperModelFileHandler(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle('speech:chooseWhisperModelFile', async (event): Promise<WhisperModelFileChoice> => {
    const options = {
      properties: ['openFile'],
      filters: [{ name: 'Whisper model', extensions: [...WHISPER_MODEL_FILE_EXTENSIONS] }]
    } satisfies Electron.OpenDialogOptions
    const parentWindow = BrowserWindow.fromWebContents(event.sender)
    const picked = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options)
    const path = picked.canceled ? undefined : picked.filePaths[0]
    return path
      ? chooseWhisperModelFile(store, getSpeechSttService(store), path)
      : { status: 'canceled' }
  })
}
