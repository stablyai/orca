// What a worker-start on this host checks its limits with: read before any effect, and counted
// again in the write transaction that records the start.

import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  WorkerCapacityRequest,
  WorkerFromEarlierRuntime
} from '../../db/worker-dispatch/worker-capacity-admission'
import type { WorkerCapacityLimits } from '../../../../../shared/orchestration/workers/worker-capacity'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'

type CapacityRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationWorkerCapacity' | 'getRuntimeId' | 'showRepo' | 'getLiveTerminalPaneKey'
>

/** A worker from before the restart counts only while this host sees its chat or terminal running. */
function runsAfterRestart(
  runtime: CapacityRuntime,
  db: OrchestrationDb
): (worker: WorkerFromEarlierRuntime) => boolean {
  let readSession: ReturnType<typeof createSessionWorkerLivenessReader> | undefined
  return (worker) => {
    readSession ??= createSessionWorkerLivenessReader(db, [])
    const session = readSession({
      agentTerminalHandle: worker.agentTerminalHandle,
      resource: { processIncarnation: worker.processIncarnation }
    })
    if (session) {
      return session.status === 'live'
    }
    return runtime.getLiveTerminalPaneKey(worker.agentTerminalHandle) !== null
  }
}

/** Undefined when this host has no limit, so such a start reads nothing more than today. */
export async function resolveWorkerCapacityRequest(
  runtime: CapacityRuntime,
  db: OrchestrationDb,
  target: { repoSelector?: string; worktreeId?: string }
): Promise<WorkerCapacityRequest | undefined> {
  const limits = runtime.getOrchestrationWorkerCapacity()
  if (!limits) {
    return undefined
  }
  // An existing worktree's ID names its project; a new one's is its repo's.
  const repoId = target.worktreeId
    ? getRepoIdFromWorktreeId(target.worktreeId)
    : target.repoSelector
      ? (await runtime.showRepo(target.repoSelector)).id
      : null
  return buildWorkerCapacityRequest(runtime, db, limits, repoId)
}

export function buildWorkerCapacityRequest(
  runtime: CapacityRuntime,
  db: OrchestrationDb,
  limits: WorkerCapacityLimits,
  repoId: string | null
): WorkerCapacityRequest {
  return {
    limits,
    repoId,
    runtimeEpoch: runtime.getRuntimeId(),
    nowMs: Date.now(),
    runsAfterRestart: runsAfterRestart(runtime, db)
  }
}
