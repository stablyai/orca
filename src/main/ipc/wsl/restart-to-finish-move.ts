import type { IpcMainInvokeEvent } from 'electron'
import { relaunchAppIfPossible } from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'

/** The next startup finishes a journaled move before the profile loads. */
export function restartToFinishMove(
  event: IpcMainInvokeEvent,
  reason: Parameters<typeof relaunchAppIfPossible>[0]
): void {
  if (!event.sender.isDestroyed()) {
    event.sender.send('app:restart-committed')
  }
  // Quit, not exit: the window and the store flush the slept panes on the way out.
  setTimeout(() => {
    relaunchAppIfPossible(reason)
    quitProcess()
  }, 150)
}
