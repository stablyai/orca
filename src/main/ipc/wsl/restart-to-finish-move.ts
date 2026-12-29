import type { IpcMainInvokeEvent } from 'electron'
import { announceRuntimeRelaunch, relaunchAppIfPossible } from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { drainGpuPreferenceRegistrySync } from '../../startup/gpu-preference/windows-gpu-preference-sync-queue'
import { fullAppWindows } from '../../window/app-window-registry'
import { prepareWindowForRestart } from '../../window/renderer-relays/native-unload-coordinator'

/** The next startup finishes a journaled move before the profile loads. */
export function restartToFinishMove(
  event: Pick<IpcMainInvokeEvent, 'sender'>,
  reason: Parameters<typeof relaunchAppIfPossible>[0]
): void {
  void prepareEveryWindow(event).finally(() => {
    // Quit, not exit: the window and the store flush the slept panes on the way out.
    setTimeout(async () => {
      try {
        // The relaunch must not race the registry write that picks its GPU.
        await drainGpuPreferenceRegistrySync()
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
async function prepareEveryWindow({ sender }: Pick<IpcMainInvokeEvent, 'sender'>): Promise<void> {
  const releases = await Promise.all(
    fullAppWindows().map(({ window }) => prepareWindowForRestart(window))
  )
  if (releases.includes(null)) {
    // One window has to ask, and its user may cancel: the others must stay usable.
    releases.forEach((release) => release?.())
  } else if (!sender.isDestroyed()) {
    sender.send('app:restart-committed')
  }
}
