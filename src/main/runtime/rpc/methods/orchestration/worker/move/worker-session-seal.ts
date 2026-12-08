import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  fenceSessionArchiveDispatch,
  getSessionArchiveDispatch,
  recordSessionArchiveDispatch
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { readWorkerPresence } from '../../../../../orchestration/db/worker-presence/worker-presence-store'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { archiveIdle } from '../../../../../orchestration/workers/session-archive/session-archive-writer'
import { archiveTurnAtFence } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'
import {
  SessionArchiveSealParams,
  SessionArchiveSupersedeParams
} from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-move-params'
import { isHelperStopDone } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { readRestartHold } from '../../../../../orchestration/db/federation/restart-hold-store'
import { stopWorkerAndHelpers } from '../worker-stop'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { splitWorktreeIdForFilesystem } from '../../../../../../../shared/worktree/id'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'

export type SessionSealReceipt = {
  dispatchId: string
  generation: number
  turn: number | null
  /** A turn started between the rest check and the stop, so it was cut; the agent resumes from there. */
  cutTurn: boolean
  sealed: true
}

export const ORCHESTRATION_SESSION_SEAL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveSeal',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: SessionArchiveSealParams,
    handler: (params, { runtime }) =>
      sealWorkerForMove(runtime, params.dispatch, params.generation, params.force === true)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveSupersede',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: SessionArchiveSupersedeParams,
    handler: (params, { runtime }) =>
      supersedeMovedWorker(runtime, params.dispatch, params.generation)
  })
]

/**
 * The source half of a move, on the host that runs the worker: at a rest, stop the agent and every
 * helper, archive the turn it ended on, and fence the Dispatch so this host never archives or
 * resumes it again. Stopping first makes the last archive whole: no new turn can start under it.
 */
export async function sealWorkerForMove(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  generation: number,
  force: boolean
): Promise<SessionSealReceipt> {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
  }
  const recorded = getSessionArchiveDispatch(db, dispatchId)
  if (recorded && (recorded.state === 'superseded' || recorded.generation > generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Dispatch ${dispatchId} was already moved by a later request. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (recorded?.state === 'sealed') {
    // Sealed by an earlier try of this move: the worker is stopped and its last turn archived.
    recordSessionArchiveDispatch(db, dispatchId, dispatch.task_id, generation)
    return { dispatchId, generation, turn: recorded.turn, cutTurn: false, sealed: true }
  }
  // Read before anything stops: a worker whose turn cannot be archived keeps running here.
  const uncarriable = whyTurnCannotMove(db, dispatchId)
  if (uncarriable) {
    throw new OrchestrationError(
      'worker_not_movable',
      `Dispatch ${dispatchId} cannot move: ${uncarriable}. It keeps running here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const before = readWorkerPresence(db, dispatchId)
  if (!force && before?.presence === 'working') {
    throw new OrchestrationError(
      'worker_busy',
      `Dispatch ${dispatchId} is in a turn; it moves at its next rest. Send the move again then, or use --force to cut the turn. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  recordSessionArchiveDispatch(db, dispatchId, dispatch.task_id, generation)
  const stopped = await stopWorkerAndHelpers(runtime, dispatchId, undefined)
  if (stopped.state !== 'stopped' || !(stopped.helpers ?? []).every(isHelperStopDone)) {
    throw new OrchestrationError(
      'stop_unknown',
      `Dispatch ${dispatchId} did not stop for certain (${stopped.lastError ?? stopped.state}); nothing was moved. Stop it with worker-stop and move it again.`
    )
  }
  // A turn that started after the rest check is cut by the stop; the archive holds what it did.
  const after = readWorkerPresence(db, dispatchId)
  const cutTurn = after !== null && before !== null && after.generation !== before.generation
  // A pack the last rest started may still run; the final one starts after it.
  await archiveIdle(dispatchId)
  const archived = await archiveTurnAtFence(
    () => db,
    dispatchId,
    () => true
  )
  if (!archived || (!archived.archived && archived.reason !== 'unchanged')) {
    const why = archived
      ? (archived.error ?? archived.reason)
      : 'no conversation or worktree to carry'
    throw new OrchestrationError(
      'session_archive_failed',
      `Dispatch ${dispatchId} stopped, but its last turn could not be archived (${why}). Move it again, or start it here with worker-start --retry-of.`
    )
  }
  if (!fenceSessionArchiveDispatch(db, dispatchId, 'sealed', generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Dispatch ${dispatchId} was moved by a later request while this one sealed it.`
    )
  }
  return {
    dispatchId,
    generation,
    turn: archived.archived
      ? archived.manifest.turn
      : (getSessionArchiveDispatch(db, dispatchId)?.turn ?? null),
    cutTurn,
    sealed: true
  }
}

/** What makes a worker's last turn impossible to archive (archiveTurnAtFence would answer null). */
function whyTurnCannotMove(db: OrchestrationDb, dispatchId: string): string | null {
  const worktreeId = db.getWorkerDispatch(dispatchId)?.worktree_id
  if (!worktreeId || !splitWorktreeIdForFilesystem(worktreeId)?.worktreePath) {
    return 'it runs in no git worktree, so there is no branch to carry'
  }
  const handle = db.getWorkerTerminalResourceByOwner(dispatchId)?.terminal_handle
  if (handle && isStructuredWorkerHandle(handle)) {
    return 'it runs in a chat, and only terminal workers carry their conversation to another computer'
  }
  return null
}

/** The home moved this worker's Task on while this host was away: fence it and stop what came back. */
export async function supersedeMovedWorker(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  generation: number
): Promise<{ dispatchId: string; superseded: boolean }> {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return { dispatchId, superseded: false }
  }
  if (!getSessionArchiveDispatch(db, dispatchId)) {
    recordSessionArchiveDispatch(db, dispatchId, dispatch.task_id, 0)
  }
  const superseded = fenceSessionArchiveDispatch(db, dispatchId, 'superseded', generation)
  // A worker held after a restart never started here: nothing runs to stop, and the hold's own
  // 'superseded' answer fails it. A stop now could only end unproven.
  if (superseded && !readRestartHold(db, dispatchId)) {
    await stopWorkerAndHelpers(runtime, dispatchId, undefined)
  }
  return { dispatchId, superseded }
}
