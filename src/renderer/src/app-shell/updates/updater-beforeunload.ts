import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_APP_RESTART_STARTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT
} from '../../../../shared/updater/updater-renderer-events'
import {
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
  ORCA_RENDERER_UNLOAD_PREVENTED_EVENT,
  restartCheckpointAbortedEvent
} from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import type { ShutdownCheckpointGuard } from '../shutdown/shutdown-checkpoint-guard'

const activeRestarts = new Set<string>()

export function isIntentionalAppRestartInProgress(): boolean {
  return activeRestarts.size > 0
}

export function registerUpdaterBeforeUnloadBypass(
  checkpoint?: ShutdownCheckpointGuard
): () => void {
  const controller = new AbortController()
  const listen = (event: string, handler: () => void): void =>
    window.addEventListener(event, handler, { signal: controller.signal })
  const release = (failed: boolean, owner?: string): void => {
    if (owner && !activeRestarts.delete(owner)) {
      return
    }
    // A superseded recovery must leave the install's checkpoint and dirty-file bypass intact.
    if (!isIntentionalAppRestartInProgress()) {
      if (failed) {
        checkpoint?.abortAfterCheckpointFailure()
      } else {
        checkpoint?.abandonAttempt()
      }
    }
  }
  for (const [started, aborted] of [
    [ORCA_APP_RESTART_STARTED_EVENT, ORCA_APP_RESTART_ABORTED_EVENT],
    [ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT]
  ]) {
    listen(started, () => activeRestarts.add(started))
    listen(aborted, () => release(false, started))
    listen(restartCheckpointAbortedEvent(aborted), () => release(true, started))
  }
  listen(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT, () => release(true))
  listen(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, () => release(false))
  return () => {
    controller.abort()
    activeRestarts.clear()
  }
}
