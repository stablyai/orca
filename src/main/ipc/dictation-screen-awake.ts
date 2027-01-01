import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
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
  const releaseAll = (): void => {
    for (const release of holds.values()) {
      release()
    }
  }
  ipcMain.on(CHANNEL, onChange)
  const stopPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake,
    (blocked) => blocked && releaseAll()
  )
  return () => {
    ipcMain.off(CHANNEL, onChange)
    stopPolicy()
    releaseAll()
  }
}
