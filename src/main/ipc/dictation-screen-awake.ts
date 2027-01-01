import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import { isKeepAwakeBlockedByTeam } from '../power/keep-awake-team-policy'
import { holdPowerSaveBlocker } from '../power/power-save-blocker-hold'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'

const CHANNEL = 'speech:screenAwake'

/** Idle screen locking can cut off a long recording, so the display stays on while a window records. */
export function registerDictationScreenAwakeHandler(): () => void {
  const holds = new Map<WebContents, () => void>()
  const onChange = ({ sender }: IpcMainEvent, recording: unknown): void => {
    if (recording !== true) {
      holds.get(sender)?.()
      return
    }
    if (holds.has(sender) || sender.isDestroyed() || isKeepAwakeBlockedByTeam()) {
      return
    }
    const releaseDisplay = holdPowerSaveBlocker('prevent-display-sleep')
    const lifetime = abortWhenRendererGone(sender)
    const release = (): void => {
      holds.delete(sender)
      lifetime.dispose()
      releaseDisplay()
    }
    holds.set(sender, release)
    lifetime.signal.addEventListener('abort', release, { once: true })
  }
  ipcMain.on(CHANNEL, onChange)
  return () => {
    ipcMain.off(CHANNEL, onChange)
    for (const release of holds.values()) {
      release()
    }
  }
}
