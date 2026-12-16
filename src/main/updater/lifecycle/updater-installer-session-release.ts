import { BrowserWindow } from 'electron'
import { killAllPty } from '../../ipc/pty/provider/kill-all'
import { mainProcessState } from '../../startup/main-process-state'
import { clearDeferredCompleteQuit } from '../../startup/quit/host-shutdown-state'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'

let frozenByInstaller = false

/** Freeze and flush open windows before native quitAndInstall closes them ahead of before-quit on macOS. */
export function freezeWindowListForInstaller(): void {
  frozenByInstaller = true
  appWindowList.freezeAndFlushForQuit()
  mainProcessState.core.runtime?.windowOwnership.freezeForQuit()
  mainProcessState.store?.markQuitPending()
}

/** Resume window-list tracking only when this installer owns the freeze and a real app quit is not underway. */
export function resumeWindowListAfterInstallerAbort(): void {
  clearDeferredCompleteQuit()
  if (!frozenByInstaller) {
    return
  }
  frozenByInstaller = false
  if (mainProcessState.isQuitting) {
    return
  }
  appWindowList.resumeAfterQuitAborted()
  mainProcessState.core.runtime?.windowOwnership.resumeAfterQuitAborted()
  mainProcessState.store?.resumeAfterQuitAborted()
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
