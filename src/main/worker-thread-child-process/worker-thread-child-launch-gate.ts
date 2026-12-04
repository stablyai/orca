import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import {
  LAUNCH_CLAIMED,
  WORKER_CHILD_IDENTITY_UNVERIFIABLE_CODE,
  type WorkerThreadChildErrorPayload,
  type WorkerThreadChildSpec
} from './worker-thread-child-process-protocol'

export type QueuedLaunchGate =
  | 'start'
  | 'withdraw'
  | { unverifiable: WorkerThreadChildErrorPayload }

/** Decided as the worker dequeues a launch, ahead of any cancel still in flight. */
export function gateQueuedLaunch(
  spec: WorkerThreadChildSpec,
  childStillRunning: (id: number) => boolean
): QueuedLaunchGate {
  const { withdrawWhenSet, withdrawUnlessLive, withdrawUnlessIdentity } = spec
  if (
    // Claimed atomically, so a withdrawal either lands first or finds the launch already underway.
    (withdrawWhenSet !== undefined &&
      Atomics.compareExchange(withdrawWhenSet, 0, 0, LAUNCH_CLAIMED) !== 0) ||
    (withdrawUnlessLive !== undefined && !childStillRunning(withdrawUnlessLive))
  ) {
    return 'withdraw'
  }
  if (!withdrawUnlessIdentity) {
    return 'start'
  }
  const current = isWindowsProcessStartTimeAvailable()
    ? withdrawUnlessIdentity.map(({ pid }) => readWindowsProcessCreationTime(pid))
    : null
  // A failed read proves nothing here; main can still read the pids and decide.
  if (current === null || current.includes(null)) {
    return {
      unverifiable: {
        message: 'This worker could not read the creation times of the bound processes',
        code: WORKER_CHILD_IDENTITY_UNVERIFIABLE_CODE
      }
    }
  }
  // A pid main bound while it named the target may name another process once its turn comes.
  return current.some((time, index) => time !== withdrawUnlessIdentity[index].creationTimeMs)
    ? 'withdraw'
    : 'start'
}

type LaunchGateField = 'withdrawWhenSet' | 'withdrawUnlessLive' | 'withdrawUnlessIdentity'

/** The process spec without the gates, which only the queue reads. */
export function withoutLaunchGates(
  spec: WorkerThreadChildSpec
): Omit<WorkerThreadChildSpec, LaunchGateField> {
  const {
    withdrawWhenSet: _flag,
    withdrawUnlessLive: _root,
    withdrawUnlessIdentity: _ids,
    ...rest
  } = spec
  return rest
}
