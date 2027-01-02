import type { IpcMainInvokeEvent } from 'electron'
import { announceRuntimeRelaunch, relaunchAppIfPossible } from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { fullAppWindows, mainWindowWebContents } from '../../window/app-window-registry'
import { prepareWindowForRestart } from '../../window/renderer-relays/native-unload-coordinator'

let lastMoveRestart = 0

/** The next startup finishes a journaled move before the profile loads. */
export function restartToFinishMove(
  event: Pick<IpcMainInvokeEvent, 'sender'> | undefined,
  reason: Parameters<typeof relaunchAppIfPossible>[0],
  recoveryCreatedAt?: number
): void {
  // A replacement core can rediscover the same journal after the user cancelled the restart.
  if (recoveryCreatedAt !== undefined && recoveryCreatedAt <= lastMoveRestart) {
    return
  }
  lastMoveRestart = Math.max(lastMoveRestart, recoveryCreatedAt ?? Date.now())
  void prepareEveryWindow(event?.sender ?? mainWindowWebContents()).finally(() => {
    // Quit, not exit: the window and the store flush the slept panes on the way out.
    setTimeout(async () => {
      try {
        if (relaunchAppIfPossible(reason)) {
          await announceRuntimeRelaunch()
        }
      } finally {
        quitProcess()
      }
    }, 150)
  })
}

/** An unprepared window asks about its unsaved files, and that question holds up the restart. */
async function prepareEveryWindow(sender: IpcMainInvokeEvent['sender'] | null): Promise<void> {
  const releases = await Promise.all(
    fullAppWindows().map(({ window }) => prepareWindowForRestart(window))
  )
  if (releases.includes(null)) {
    // One window has to ask, and its user may cancel: the others must stay usable.
    releases.forEach((release) => release?.())
  } else if (sender && !sender.isDestroyed()) {
    sender.send('app:restart-committed')
  }
}
