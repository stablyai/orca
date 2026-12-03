import { BrowserWindow } from 'electron'
import { killAllPty } from '../../ipc/pty/provider/kill-all'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'

/** Freeze and flush open windows before native quitAndInstall closes them ahead of before-quit on macOS. */
export function freezeWindowListForInstaller(): void {
  appWindowList.freezeAndFlushForQuit()
}

/** Resume window-list tracking when an update install aborts before quitting. */
export function resumeWindowListAfterInstallerAbort(): void {
  appWindowList.resumeAfterQuitAborted()
}

/** Past the install commit: end local PTYs and let windows close without their close guards. */
export function releaseSessionsForInstaller(): number {
  killAllPty()
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    win.removeAllListeners('close')
  }
  return windows.length
}
