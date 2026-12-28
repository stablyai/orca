import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { runLifecycleWriteTransaction } from '../../../../../orchestration/db/lifecycle-write-transaction-runner'
import { readHostTaskRepo } from '../../../../../orchestration/db/hosts/host-repo-store'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import {
  getRemoteRunLink,
  openRemoteRunLink
} from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { getLiveRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import {
  beginTaskMove,
  continueTaskMove,
  getTaskMoveGeneration,
  reclaimOrphanedTaskMove,
  type TaskMoveGenerationRow
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { ARCHIVE_HERE, type ArchiveHost } from './session-archive-relay'

/** Where the worker being moved runs: this Orca (no environment) or a paired server. */
/** The `--to` value that means this Orca. */
export const MOVE_TO_HERE = 'here'

export type MoveSource = {
  taskId: string
  environmentId: string | null
  conversationId: string | null
}

/** Tasks this process is moving now, each under its move's token; a row left moving by a restarted
 *  process is reclaimed. */
const movesInFlight = new Map<string, symbol>()

/** Marks the Task moving here until the returned call; a re-placement rolled back while it hung
 *  does not clear the move that took over. */
export function trackMoveInFlight(taskId: string): () => void {
  const token = Symbol(taskId)
  movesInFlight.set(taskId, token)
  return () => {
    if (movesInFlight.get(taskId) === token) {
      movesInFlight.delete(taskId)
    }
  }
}

export function isMoveInFlight(taskId: string): boolean {
  return movesInFlight.has(taskId)
}

/** Begins this move, or takes up the failed one of the same Dispatch where it stopped. */
export function takeMove(
  runtime: OrcaRuntimeService,
  source: MoveSource,
  dispatchId: string,
  kind: 'moving' | 'resuming',
  target: string
): TaskMoveGenerationRow {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const taken = runLifecycleWriteTransaction(db.db, 'take_task_move', () => {
    if (!movesInFlight.has(source.taskId)) {
      reclaimOrphanedTaskMove(db, source.taskId)
    }
    const prior = getTaskMoveGeneration(db, source.taskId)
    if (prior?.state === 'failed' && prior.current_dispatch_id === dispatchId && prior.phase) {
      return continueTaskMove(db, source.taskId, dispatchId, target)
    }
    return currentDispatchOf(runtime, source) === dispatchId
      ? beginTaskMove(db, source.taskId, dispatchId, kind, target)
      : null
  })
  if (!taken) {
    const prior = getTaskMoveGeneration(db, source.taskId)
    const why =
      prior?.phase === 'starting' && prior.target !== target
        ? `its start on ${prior.target} may have run; move it to that target again to finish it`
        : 'it is being moved or resumed, or this is no longer its current attempt'
    throw new OrchestrationError(
      'move_in_progress',
      `Task ${source.taskId} cannot move from Dispatch ${dispatchId}: ${why}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return taken
}

export function describeSource(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  dispatchId: string
): MoveSource {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const remote = getRemoteDispatch(db, dispatchId)
  if (remote) {
    return {
      taskId: remote.task_id,
      environmentId: remote.environment_id,
      conversationId: remote.conversation_id
    }
  }
  const local = db.dispatches.getDispatchContextById(dispatchId)
  if (!local) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
  }
  return { taskId: local.task_id, environmentId: null, conversationId: null }
}

/** The worker's own server, through the link its Run placed it with. */
export function sourceHost(runtime: OrcaRuntimeService, source: MoveSource): ArchiveHost {
  const link = source.conversationId
    ? getRemoteRunLink(runtime.parts.orchestration.getOrchestrationDb(), source.conversationId)
    : undefined
  return link ? { kind: 'server', link } : ARCHIVE_HERE
}

/** The target, through the Task's Run's link to it: the start that follows uses the same link. */
export function serverHost(
  runtime: OrcaRuntimeService,
  taskId: string,
  server: OrchestrationWorkerServer
): ArchiveHost {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const runId = db.tasks.getTask(taskId)?.run_id
  if (!runId) {
    throw new OrchestrationError('task_not_found', `Task ${taskId} was not found.`)
  }
  const link = openRemoteRunLink(db, runId, server, (handle, type) =>
    runtime.parts.mail.notifyMessageArrived(handle, type)
  )
  return { kind: 'server', link }
}

export function currentDispatchOf(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  source: MoveSource
): string | null {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  return source.environmentId !== null
    ? (getLiveRemotePlacement(db, source.taskId)?.dispatch_id ?? null)
    : (db.dispatches.getDispatchContext(source.taskId)?.id ?? null)
}

/** The server the worker ran on, by the name its Run's link recorded; this computer when local. */
export function sourceName(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  source: MoveSource
): string {
  const link = source.conversationId
    ? getRemoteRunLink(runtime.parts.orchestration.getOrchestrationDb(), source.conversationId)
    : undefined
  return link?.server_name ?? source.environmentId ?? MOVE_TO_HERE
}

/** The project the worker's start named on its host; null for a local worker or none named. */
export function startRepoOf(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  source: MoveSource
): string | null {
  return source.environmentId === null
    ? null
    : (readHostTaskRepo(
        runtime.parts.orchestration.getOrchestrationDb(),
        source.taskId,
        source.environmentId
      )?.hostRepo ?? null)
}
