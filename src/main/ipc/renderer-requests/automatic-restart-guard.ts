import type { WebContents } from 'electron'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { clearRuntimeRestartMarker } from '../../runtime/rpc/server/runtime-restart-marker-file'
import {
  announceRuntimeRelaunch,
  relaunchApp,
  runBeforeRelaunchCleanup
} from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { appWindows, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { quitAttemptCoordinator } from '../../window/quit-attempt-coordinator'

/** Reopen can be the only copy of unsaved edits in any one of the live documents. */
export function createAutomaticRestartGuard() {
  const holds = new Map<WebContents, () => void>()
  let pending = false
  let registered = false

  function setHeld(sender: WebContents, held: boolean): void {
    if (!held) {
      holds.get(sender)?.()
      return
    }
    if (holds.has(sender)) {
      return
    }
    const release = (): void => {
      holds.delete(sender)
      sender.off('did-navigate', release)
      sender.off('render-process-gone', release)
      sender.off('destroyed', release)
    }
    holds.set(sender, release)
    sender.once('did-navigate', release)
    sender.once('render-process-gone', release)
    sender.once('destroyed', release)
  }

  function assertAvailable(): void {
    if (holds.size || pending) {
      throw new Error('Automatic chunk recovery unavailable')
    }
  }

  async function restart(sender: WebContents, cleanup?: () => void | Promise<void>): Promise<void> {
    assertAvailable()
    const frame = sender.mainFrame
    pending = true
    const assertCurrent = (): void => {
      if (holds.size || sender.isDestroyed() || sender.mainFrame !== frame || sender.isCrashed()) {
        throw new Error('Automatic chunk recovery withdrawn')
      }
    }
    try {
      await runBeforeRelaunchCleanup(cleanup)
      await new Promise<void>((resolve) => setTimeout(resolve, 150))
      assertCurrent()
      await announceRuntimeRelaunch()
      try {
        // Registration cannot be undone. Leave no await between the last check and quit.
        assertCurrent()
        if (!registered) {
          relaunchApp('installed-bundle-replaced')
          registered = true
        }
      } catch (error) {
        await clearRuntimeRestartMarker(getCanonicalUserDataPath())
        throw error
      }
      const unregister = quitAttemptCoordinator.registerParticipant({
        onQuitAttemptAborted() {
          unregister()
          pending = false
          signalAutomaticQuit(false)
          if (!sender.isDestroyed() && sender.mainFrame === frame) {
            frame.send('window:unload-prevented')
          }
        }
      })
      try {
        signalAutomaticQuit(true)
        quitProcess()
      } catch (error) {
        unregister()
        signalAutomaticQuit(false)
        throw error
      }
    } catch (error) {
      pending = false
      throw error
    }
  }
  return { setHeld, assertAvailable, restart }
}

function signalAutomaticQuit(active: boolean): void {
  for (const entry of appWindows()) {
    if (!isAppWindowRendererCrashed(entry)) {
      entry.window.webContents.send('app:automaticQuit', active)
    }
  }
}
