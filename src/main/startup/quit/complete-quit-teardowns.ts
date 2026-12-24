import { drainBackendShutdownCheckpoint } from '../../ipc/runtime-client/backend-shutdown-checkpoint'
import { mainProcessState as state } from '../main-process-state'
import { quitTeardownDeadlineMs, type NamedQuitTeardown } from './quit-teardown-deadline'

/** Stops the backend and, on complete quit, the daemons it leaves behind for this profile. */
export function beginBackendQuitTeardowns(
  updateQuitInProgress: boolean,
  daemonStopDeadlineAt?: number
): NamedQuitTeardown[] {
  const pendingCheckpoint = state.awaitPendingBackendShutdownCheckpoint
  state.awaitPendingBackendShutdownCheckpoint = null
  const checkpointDrainMs = Math.max(
    1_000,
    Math.floor(quitTeardownDeadlineMs(updateQuitInProgress) / 2)
  )
  const checkpointDrain = drainBackendShutdownCheckpoint(pendingCheckpoint, checkpointDrainMs)
  if (daemonStopDeadlineAt === undefined) {
    return [{ name: 'backend', promise: checkpointDrain.then(() => state.backend?.stop()) }]
  }
  const daemonStop = import('../../daemon/launch/complete-quit-daemon-stop')
  // The backend may remove its daemon's PID record, so read the records first.
  const observedDaemons = daemonStop.then((daemon) => daemon.captureDesktopProfileDaemons())
  const backendStop = Promise.allSettled([observedDaemons, checkpointDrain]).then(() =>
    state.backend?.stop()
  )
  return [
    { name: 'backend', promise: backendStop },
    {
      name: 'daemon',
      promise: Promise.all([daemonStop, observedDaemons, backendStop]).then(([daemon, observed]) =>
        daemon.stopDesktopProfileTerminalDaemons(daemonStopDeadlineAt, observed)
      )
    }
  ]
}

export function watchLocalDaemonStop(teardowns: readonly NamedQuitTeardown[]): {
  confirmed: boolean
} {
  const stop = { confirmed: false }
  void teardowns
    .find(({ name }) => name === 'daemon')
    ?.promise.then(
      () => {
        stop.confirmed = true
      },
      (error: unknown) => console.error('[quit] Failed to stop local daemons:', error)
    )
  return stop
}
