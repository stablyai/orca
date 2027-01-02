import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { saveDictationRecording } from '../speech/dictation-recording-store'
import { openPathWithSystemDefault, SYSTEM_OPEN_UNCONFIRMED } from '../system-default-open-path'
import { isFullTrustRendererSender } from './renderer-requests/main-renderer-sender-trust'

const SAVE_CHANNEL = 'dictationRecordings:save'
const OPEN_CHANNEL = 'dictationRecordings:openFolder'

const recordingsDirectory = (): string => join(app.getPath('userData'), 'dictation-recordings')

function assertTrusted(event: IpcMainInvokeEvent): void {
  if (!isFullTrustRendererSender(event.sender)) {
    throw new Error('Unauthorized dictation recordings sender')
  }
}

/** Registered in the Electron main process in both core-owner modes, so files stay on this computer. */
export function registerDictationRecordingHandlers(): () => void {
  ipcMain.handle(SAVE_CHANNEL, (event, bytes: unknown, text: unknown) => {
    assertTrusted(event)
    return saveDictationRecording(recordingsDirectory(), bytes, text)
  })
  ipcMain.handle(OPEN_CHANNEL, async (event) => {
    assertTrusted(event)
    const directory = recordingsDirectory()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const error = await openPathWithSystemDefault(directory)
    if (error && error !== SYSTEM_OPEN_UNCONFIRMED) {
      throw new Error(error)
    }
  })
  return () => {
    ipcMain.removeHandler(SAVE_CHANNEL)
    ipcMain.removeHandler(OPEN_CHANNEL)
  }
}
