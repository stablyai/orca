import type { Bot } from '../../../shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { readWorkerTerminalHostScope } from '../../../shared/orchestration/workers/worker-terminal-host-scope'
import { dispatchStarterBotId } from '../../bots/bot-item-dispatch-facts'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { dispatchCompletionEpoch } from '../../runtime/orchestration/db/dispatch-context/dispatch-completion-epoch'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  DispatchStatus,
  WorkerDispatchState
} from '../../runtime/orchestration/db/orchestration-records'
import {
  WORKER_DISPATCH_WORKTREE_EXPR,
  workerEffectsCreatedWorktree
} from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import {
  WORKER_SETTLED_STATES,
  type WorkerTerminalReleaseState
} from '../../runtime/orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  addToOrchestrationSetMap,
  collectOrchestrationPendingQuestionsAndReports,
  emptyOrchestrationBotCleanupSnapshot,
  orchestrationTableExists,
  parseOrchestrationStringArray,
  type OrchestrationBotCleanupSnapshot
} from './workspace-cleanup-bot-orchestration-reports'

export {
  emptyOrchestrationBotCleanupSnapshot,
  type OrchestrationBotCleanupSnapshot
} from './workspace-cleanup-bot-orchestration-reports'

type LocalWorkerRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  effects: string
  terminal_handle: string | null
  run_id: string | null
  dispatch_status: DispatchStatus | null
  follow_up_of_dispatch_id: string | null
  assignee_handle: string | null
  assignee_orca_session_id: string | null
  origin_ref: string | null
}

type RemoteAttachmentRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  effects: string
  terminal_handle: string | null
}

type WorkerTerminalRow = {
  origin_dispatch_id: string
  owner_dispatch_id: string
  prior_owner_dispatch_ids: string
  created_at: string
  host_scope: string | null
  worktree_id: string | null
  release_state: WorkerTerminalReleaseState
}

const ORIGIN_ITEM_PREFIX = 'bot-item:'
const MAX_LINEAGE_DEPTH = 32

/** Single-pass bulk read of orchestration worker, question, and queued-report state, scoped to `worktreeIds`. */
export function readOrchestrationBotCleanupSnapshot(
  openDb: () => OrchestrationDb | null,
  bots: readonly Bot[],
  worktreeIds: ReadonlySet<string>
): OrchestrationBotCleanupSnapshot {
  if (worktreeIds.size === 0) {
    return emptyOrchestrationBotCleanupSnapshot(false)
  }
  try {
    const db = openDb()
    if (!db) {
      return emptyOrchestrationBotCleanupSnapshot(false)
    }
    const snapshot = emptyOrchestrationBotCleanupSnapshot(false)
    const idsJson = JSON.stringify([...worktreeIds])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exact columns.
    const localRows = db.db
      .prepare(
        `SELECT w.dispatch_id, w.state, w.effects, w.agent_terminal_handle AS terminal_handle,
                ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id,
                d.run_id, d.status AS dispatch_status, d.follow_up_of_dispatch_id,
                d.assignee_handle, d.assignee_orca_session_id, d.origin_ref
           FROM worker_dispatches w
           LEFT JOIN dispatch_contexts d ON d.id = w.dispatch_id
          WHERE (${WORKER_DISPATCH_WORKTREE_EXPR}) IN (SELECT value FROM json_each(?))`
      )
      .all(idsJson) as LocalWorkerRow[]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exact columns.
    const remoteRows = orchestrationTableExists(db, 'remote_dispatch_attachments')
      ? (db.db
          .prepare(
            `SELECT dispatch_id, state, effects, terminal_handle, worktree_id
               FROM remote_dispatch_attachments
              WHERE worktree_id IN (SELECT value FROM json_each(?))`
          )
          .all(idsJson) as RemoteAttachmentRow[])
      : []
    if (localRows.length === 0 && remoteRows.length === 0) {
      return snapshot
    }
    const matchedDispatchIds = [
      ...new Set([
        ...localRows.map((row) => row.dispatch_id),
        ...remoteRows.map((row) => row.dispatch_id)
      ])
    ]
    const matchedRunIds = [
      ...new Set(localRows.map((row) => row.run_id).filter((id): id is string => id !== null))
    ]
    const peerRunConversationByRunId = new Map<string, string>()
    if (matchedRunIds.length > 0 && orchestrationTableExists(db, 'peer_runs')) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects run_id and conversation_id.
      const peerRuns = db.db
        .prepare(
          `SELECT run_id, conversation_id FROM peer_runs
            WHERE run_id IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify(matchedRunIds)) as { run_id: string; conversation_id: string }[]
      for (const row of peerRuns) {
        peerRunConversationByRunId.set(row.run_id, row.conversation_id)
      }
    }
    const matchedDispatchJson = JSON.stringify(matchedDispatchIds)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exact terminal columns.
    const terminalRows = db.db
      .prepare(
        `SELECT origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, created_at,
                host_scope, worktree_id, release_state
           FROM worker_terminal_resources
          WHERE worktree_id IN (SELECT value FROM json_each(?))
         UNION
         SELECT origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, created_at,
                host_scope, worktree_id, release_state
           FROM worker_terminal_resources
          WHERE origin_dispatch_id IN (SELECT value FROM json_each(?))
         UNION
         SELECT origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, created_at,
                host_scope, worktree_id, release_state
           FROM worker_terminal_resources
          WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all(idsJson, matchedDispatchJson, matchedDispatchJson) as WorkerTerminalRow[]
    const startedAtByOrigin = new Map<string, number>()
    const owners = new Set<string>()
    const handedOff = new Set<string>()
    const releasedWorktreeIds = new Set<string>()
    const heldWorktreeIds = new Set<string>()
    for (const row of terminalRows) {
      const startedAt = dispatchCompletionEpoch(row.created_at)
      const hostScope = readWorkerTerminalHostScope(row.host_scope).kind
      if (startedAt !== null && (hostScope === 'absent' || hostScope === 'local')) {
        startedAtByOrigin.set(row.origin_dispatch_id, startedAt)
      }
      owners.add(row.owner_dispatch_id)
      for (const prior of parseOrchestrationStringArray(row.prior_owner_dispatch_ids)) {
        handedOff.add(prior)
      }
      if (row.worktree_id !== null) {
        ;(row.release_state === 'released' ? releasedWorktreeIds : heldWorktreeIds).add(
          row.worktree_id
        )
      }
    }
    const dispatchesByFromHandle = new Map<string, Set<string>>()
    const uses = new Map<string, { startedAt: number | null; held: boolean }>()
    const sessionRecords = bots.length > 0 ? readAgentSessionRecordStore() : null
    const starterBotCache = new Map<string, boolean>()
    const isBotStarted = (dispatchId: string): boolean => {
      const cached = starterBotCache.get(dispatchId)
      if (cached !== undefined) {
        return cached
      }
      let result = false
      if (bots.length > 0) {
        const seen = new Set<string>()
        let current: string | null = dispatchId
        while (current && !seen.has(current) && seen.size < MAX_LINEAGE_DEPTH) {
          seen.add(current)
          if (dispatchStarterBotId(db, current, bots, sessionRecords) !== null) {
            result = true
            break
          }
          const ctx = db.getDispatchContextById(current)
          current = ctx?.follow_up_of_dispatch_id ?? ctx?.creator_dispatch_id ?? null
        }
      }
      starterBotCache.set(dispatchId, result)
      return result
    }
    const recordUse = (
      worktreeId: string,
      dispatchId: string,
      state: WorkerDispatchState,
      effects: string,
      terminalHandle: string | null,
      dispatchStatus?: DispatchStatus | null
    ): void => {
      const use = uses.get(worktreeId) ?? { startedAt: null, held: false }
      const startedAt = startedAtByOrigin.get(dispatchId)
      if (startedAt !== undefined && workerEffectsCreatedWorktree(effects, worktreeId)) {
        use.startedAt = Math.max(use.startedAt ?? 0, startedAt)
      }
      use.held ||=
        dispatchStatus === 'pending' ||
        dispatchStatus === 'dispatched' ||
        !WORKER_SETTLED_STATES.includes(state) ||
        (!owners.has(dispatchId) && terminalHandle !== null && !handedOff.has(dispatchId))
      uses.set(worktreeId, use)
    }
    for (const row of localRows) {
      addToOrchestrationSetMap(snapshot.dispatchesByWorktree, row.worktree_id, row.dispatch_id)
      addToOrchestrationSetMap(
        dispatchesByFromHandle,
        `dispatch:${row.dispatch_id}`,
        row.dispatch_id
      )
      if (row.assignee_handle) {
        addToOrchestrationSetMap(dispatchesByFromHandle, row.assignee_handle, row.dispatch_id)
      }
      if (row.assignee_orca_session_id) {
        addToOrchestrationSetMap(
          snapshot.sessionsByWorktree,
          row.worktree_id,
          row.assignee_orca_session_id
        )
        if (isOrcaSessionId(row.assignee_orca_session_id)) {
          addToOrchestrationSetMap(
            dispatchesByFromHandle,
            formatOrcaSessionAddress(row.assignee_orca_session_id),
            row.dispatch_id
          )
        }
      }
      if (row.follow_up_of_dispatch_id) {
        snapshot.followUpParents.set(row.dispatch_id, row.follow_up_of_dispatch_id)
      }
      if (row.origin_ref?.startsWith(ORIGIN_ITEM_PREFIX)) {
        addToOrchestrationSetMap(
          snapshot.itemUidsByWorktree,
          row.worktree_id,
          row.origin_ref.slice(ORIGIN_ITEM_PREFIX.length)
        )
      }
      if (row.run_id && peerRunConversationByRunId.has(row.run_id)) {
        snapshot.crossHostWorkerWorktrees.add(row.worktree_id)
      }
      if (
        workerEffectsCreatedWorktree(row.effects, row.worktree_id) &&
        isBotStarted(row.dispatch_id)
      ) {
        snapshot.localBotStarterWorktrees.add(row.worktree_id)
      }
      recordUse(
        row.worktree_id,
        row.dispatch_id,
        row.state,
        row.effects,
        row.terminal_handle,
        row.dispatch_status
      )
    }
    for (const row of remoteRows) {
      addToOrchestrationSetMap(snapshot.dispatchesByWorktree, row.worktree_id, row.dispatch_id)
      addToOrchestrationSetMap(
        dispatchesByFromHandle,
        `dispatch:${row.dispatch_id}`,
        row.dispatch_id
      )
      snapshot.crossHostWorkerWorktrees.add(row.worktree_id)
      recordUse(row.worktree_id, row.dispatch_id, row.state, row.effects, row.terminal_handle)
    }
    collectOrchestrationPendingQuestionsAndReports({
      db,
      localRows,
      remoteRows,
      peerRunConversationByRunId,
      dispatchesByFromHandle,
      pendingQuestionDispatches: snapshot.pendingQuestionDispatches,
      queuedReportDispatches: snapshot.queuedReportDispatches
    })
    for (const [worktreeId, use] of uses) {
      if (use.startedAt !== null) {
        snapshot.workerCreatedAt.set(worktreeId, use.startedAt)
      }
      if (!use.held && releasedWorktreeIds.has(worktreeId) && !heldWorktreeIds.has(worktreeId)) {
        snapshot.workerReleased.add(worktreeId)
      } else {
        snapshot.workerHeld.add(worktreeId)
      }
    }
    return snapshot
  } catch (error) {
    console.warn(
      '[workspace-cleanup] Failed reading orchestration bot evidence; failing closed',
      error
    )
    return emptyOrchestrationBotCleanupSnapshot(true)
  }
}
