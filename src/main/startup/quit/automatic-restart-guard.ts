import type { WebContents, WebFrameMain } from 'electron'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { clearRuntimeRestartMarker } from '../../runtime/rpc/server/runtime-restart-marker-file'
import { announceRuntimeRelaunch, runRegisteredRelaunchCleanup } from './app-relaunch'
import { quitProcess } from './process-quit-request'
import { appWindows, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { quitAttemptCoordinator } from '../../window/quit-attempt-coordinator'

/** Reopen can be the only copy of unsaved edits in any one of the live documents. */
function createAutomaticRestartGuard() {
  const holds = new Map<WebContents, () => void>()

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
    if (holds.size) {
      throw new Error('Automatic chunk recovery unavailable')
    }
  }

  async function restart(
    register: () => void,
    request?: { sender: WebContents; requester: WebContents; id: string }
  ): Promise<void> {
    const frame = request?.sender.mainFrame
    const origin = request?.requester.mainFrame
    const assertCurrent = (): void => {
      assertAvailable()
      if (request && (!current(request.sender, frame) || !current(request.requester, origin))) {
        throw new Error('Automatic chunk recovery withdrawn')
      }
    }
    assertCurrent()
    await runRegisteredRelaunchCleanup()
    await new Promise<void>((resolve) => setTimeout(resolve, 150))
    assertCurrent()
    await announceRuntimeRelaunch()
    try {
      if (origin && request && !(await confirmRecovery(origin, request.id))) {
        throw new Error('Automatic chunk recovery withdrawn')
      }
      // No await between the last ownership check, irreversible registration and quit.
      assertCurrent()
      register()
    } catch (error) {
      await clearRuntimeRestartMarker(getCanonicalUserDataPath())
      throw error
    }
    const unregister = quitAttemptCoordinator.registerParticipant({
      onQuitAttemptAborted() {
        unregister()
        signalAutomaticQuit(false)
        if (request && frame && current(request.sender, frame)) {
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
  }
  return { setHeld, assertAvailable, restart }
}

export const automaticRestart = createAutomaticRestartGuard()

function current(sender: WebContents, frame?: WebFrameMain): boolean {
  return !sender.isDestroyed() && !sender.isCrashed() && sender.mainFrame === frame
}

function confirmRecovery(frame: WebFrameMain, id: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = 'app:chunkRecoveryConfirmed'
    const ipc = frame.ipc
    const finish = (accepted: boolean): void => {
      clearTimeout(timer)
      ipc.off(channel, onReply)
      resolve(accepted)
    }
    const onReply = (_event: unknown, requestId: unknown, accepted: unknown): void => {
      if (requestId === id) {
        finish(accepted === true)
      }
    }
    const timer = setTimeout(() => finish(false), 5000)
    ipc.on(channel, onReply)
    try {
      frame.send('app:confirmChunkRecovery', id)
    } catch {
      finish(false)
    }
  })
}

function signalAutomaticQuit(active: boolean): void {
  for (const entry of appWindows()) {
    if (!isAppWindowRendererCrashed(entry)) {
      entry.window.webContents.send('app:automaticQuit', active)
    }
  }
}
