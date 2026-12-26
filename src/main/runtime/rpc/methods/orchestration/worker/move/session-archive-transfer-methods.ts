import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import {
  SessionArchiveDescribeParams,
  SessionArchiveImportAbortParams,
  SessionArchiveImportBeginParams,
  SessionArchiveImportChunkParams,
  SessionArchiveImportCommitParams,
  SessionArchiveReadParams
} from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-move-params'
import type { RpcContext } from '../../../../core'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  abortTurnImport,
  beginTurnImport,
  commitTurnImport,
  describeLatestTurn,
  readTurnChunk,
  writeTurnChunk,
  type ArchiveTurnRef
} from '../../../../../orchestration/workers/session-archive/session-archive-transfer'
import {
  newestTurnNumber,
  openSessionArchiveRoot
} from '../../../../../orchestration/workers/session-archive/session-archive-store'
import { turnImportedBy } from '../../../../../orchestration/workers/session-archive/session-archive-owner'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'

const userData = (): string => getAppEnvironment().getPath('userData')
const NOTHING = { kind: 'writes', targets: {} } as const

/** The paired Orca coordinating a Run here, as its import owner key; anyone else is refused. */
function peerOwner(ctx: RpcContext): { owner: string; runId: string } {
  const caller = ctx.orchestrationCaller
  if (caller?.kind !== 'peer') {
    throw new OrchestrationError(
      'permission_denied',
      'Only the Orca coordinating this Run may move its archives. No effects were applied.',
      { effectsApplied: false }
    )
  }
  return { owner: caller.peerRun.conversation_id, runId: caller.peerRun.run_id }
}

/**
 * A caller may read an archive of a Dispatch that ran here for a Task of its Run, or one it brought
 * here itself. Anything else, including an archive whose Task was since deleted, stays unread.
 */
async function mayRead(
  ctx: RpcContext,
  ref: ArchiveTurnRef,
  turn: number | null
): Promise<boolean> {
  const { owner, runId } = peerOwner(ctx)
  const db = ctx.runtime.getOrchestrationDb()
  const ranHere =
    db.tasks.getTask(ref.taskId)?.run_id === runId &&
    db.dispatches.getDispatchContextById(ref.dispatchId)?.task_id === ref.taskId
  // Otherwise only a turn this caller brought here itself, by that turn's own mark.
  return ranHere || (turn !== null && turnImportedBy(userData(), { ...ref, turn }, owner))
}

/** Writes may bring in a Task this host never ran; one of another Run here is refused. */
function writer(ctx: RpcContext, ref: ArchiveTurnRef): string {
  const { owner, runId } = peerOwner(ctx)
  const task = ctx.runtime.getOrchestrationDb().tasks.getTask(ref.taskId)
  if (task && task.run_id !== runId) {
    throw new OrchestrationError(
      'permission_denied',
      `Task ${ref.taskId} belongs to another Run here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return owner
}

/** The session archive over the paired channel: the coordinator copies a turn between hosts that share no root. */
export const SESSION_ARCHIVE_TRANSFER_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveDescribe',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveDescribeParams,
    handler: async (params, ctx) => {
      // Entitlement is settled from names and marks alone, before any turn is read or hashed.
      peerOwner(ctx)
      const root = await openSessionArchiveRoot(userData())
      const newest = await newestTurnNumber(root, params.taskId, params.dispatchId)
      if (!(await mayRead(ctx, params, newest))) {
        return { rootId: root.rootId, manifest: null }
      }
      const described = await describeLatestTurn(userData(), params)
      const allowed = await mayRead(ctx, params, described.manifest?.turn ?? null)
      // The root id alone tells a shared root apart; the turn itself only its Run's coordinator reads.
      return allowed ? described : { rootId: described.rootId, manifest: null }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveRead',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveReadParams,
    handler: async (params, ctx) => {
      if (!(await mayRead(ctx, params, params.turn))) {
        throw new OrchestrationError('permission_denied', 'This archive is not yours to read.')
      }
      return readTurnChunk(userData(), params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveImportBegin',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveImportBeginParams,
    handler: (params, ctx) => beginTurnImport(userData(), { ...params, owner: writer(ctx, params) })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveImportChunk',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveImportChunkParams,
    handler: (params, ctx) => writeTurnChunk({ ...params, owner: writer(ctx, params) })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveImportCommit',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveImportCommitParams,
    handler: (params, ctx) =>
      commitTurnImport(userData(), { ...params, owner: writer(ctx, params) })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionArchiveImportAbort',
    access: NOTHING,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionArchiveImportAbortParams,
    handler: async (params, ctx) => {
      await abortTurnImport({ ...params, owner: writer(ctx, params) })
      return { ok: true }
    }
  })
]
