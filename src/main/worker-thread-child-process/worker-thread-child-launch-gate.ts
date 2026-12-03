import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import {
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
  if (withdrawUnlessIdentity && !isWindowsProcessStartTimeAvailable()) {
    return {
      unverifiable: {
        message: 'This worker cannot read Windows process creation times',
        code: WORKER_CHILD_IDENTITY_UNVERIFIABLE_CODE
      }
    }
  }
  const withdrawn =
    (withdrawWhenSet !== undefined && Atomics.load(withdrawWhenSet, 0) !== 0) ||
    (withdrawUnlessLive !== undefined && !childStillRunning(withdrawUnlessLive)) ||
    // A pid main bound while it named the target may name another process once its turn comes.
    withdrawUnlessIdentity?.some(
      ({ pid, creationTimeMs }) => readWindowsProcessCreationTime(pid) !== creationTimeMs
    ) === true
  return withdrawn ? 'withdraw' : 'start'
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
