// Strictly indexed SQL queries on orchestration.sqlite for workspace cleanup bot holds.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDbConnection } from '../../../runtime/orchestration/db/orchestration-db'
import type { WorkerDispatchState } from '../../../runtime/orchestration/db/orchestration-records'
import {
  WORKER_DISPATCH_WORKTREE_EXPR,
  WORKER_TERMINAL_HOLD_COLUMNS_SQL,
  type WorkerTerminalHoldRow
} from '../../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { findUnheldExternalWorkerTerminalIds } from '../../../runtime/orchestration/db/worker-dispatch/external-worker-terminal-holds'

export type LocalDispatchRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  stage: string
  created_at: string
  effects: string
  terminal_handle: string | null
}

export type RemoteAttachmentRow = {
  dispatch_id: string
  worktree_id: string
  state: WorkerDispatchState
  stage: string
  created_at: string
  effects: string
  terminal_handle: string | null
}

export type DispatchMetaRow = {
  id: string
  run_id: string
  status: string
  assignee_handle: string | null
  assignee_orca_session_id: string | null
  creator_orca_session_id: string | null
  origin_ref: string | null
  host_scope: string | null
  created_at: string | null
  completed_at: string | null
  coordinator_orca_session_id: string | null
}

export type BotOrchestrationRawRows = {
  localDispatches: LocalDispatchRow[]
  remoteAttachments: RemoteAttachmentRow[]
  worktreeTerminals: WorkerTerminalHoldRow[]
  dispatchTerminals: WorkerTerminalHoldRow[]
  dispatchMetaById: Map<string, DispatchMetaRow>
  dispatchIdsByWorktree: Map<string, Set<string>>
  pendingQuestionDispatches: Set<string>
  unreadReportDispatches: Set<string>
  unreadReportHandles: Set<string>
  unheldExternalTerminalIds: Set<string>
}

const UNREAD_REPORT_TYPES_SQL = `('worker_done', 'escalation', 'merge_ready', 'handoff', 'decision_gate', 'question')`

// A paired worker's closed ask in its peer Run cannot be answered once the worker ended without
// succeeding, and no local reader can mark that mirror row read after the client acknowledged it.
// CROSS JOIN + unlikely() pin PK/unique lookups across fresh, uniform-stale and uneven-stale stats.
function closedUnanswerablePeerQuestionSql(dispatchMatch = ''): string {
  return `m.type = 'question'
    AND EXISTS (
      SELECT 1
        FROM question_threads AS q
        CROSS JOIN peer_runs AS pr ON unlikely(pr.run_id = q.run_id)
        CROSS JOIN dispatch_contexts AS d ON unlikely(d.id = q.dispatch_id)
        LEFT JOIN worker_dispatches AS w ON unlikely(w.dispatch_id = q.dispatch_id)
        CROSS JOIN federation_relay_items AS r
          ON r.dispatch_id = pr.conversation_id
         AND r.direction = 'to_home'
         AND unlikely(r.message_id = m.id)
         AND r.kind = 'worker_mail'
         AND r.acked_at IS NOT NULL
       WHERE unlikely(q.message_id = m.id)
         ${dispatchMatch}
         AND +q.status = 'closed'
         AND m.to_handle = 'run:' || pr.run_id
         AND +d.status IN ('failed', 'circuit_broken')
         AND (w.state IS NULL OR +w.state IN ('failed', 'stopped', 'abandoned'))
    )`
}

/** Queries ONLY rows touching `worktreeIds` using pinned/scoped indexes — never scans unrelated history. */
export function queryBotOrchestrationRows(
  db: OrchestrationDbConnection,
  worktreeIds: readonly string[]
): BotOrchestrationRawRows | null {
  const worktreeJson = JSON.stringify(worktreeIds)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects these exact columns.
  const localDispatches = db.db
    .prepare(
      `SELECT w.dispatch_id, w.state, w.stage, w.created_at, w.effects,
              w.agent_terminal_handle AS terminal_handle,
              (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id
         FROM json_each(?) AS target
         CROSS JOIN worker_dispatches AS w
           ON (${WORKER_DISPATCH_WORKTREE_EXPR}) = target.value
        WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)`
    )
    .all(worktreeJson) as LocalDispatchRow[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects these exact columns.
  const remoteAttachments = db.db
    .prepare(
      `SELECT r.dispatch_id, r.state, r.stage, r.created_at, r.effects, r.terminal_handle, r.worktree_id
         FROM json_each(?) AS target
         CROSS JOIN remote_dispatch_attachments AS r
           ON r.worktree_id = target.value`
    )
    .all(worktreeJson) as RemoteAttachmentRow[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects these exact columns.
  const worktreeTerminals = db.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_HOLD_COLUMNS_SQL}
         FROM json_each(?) AS target
         CROSS JOIN worker_terminal_resources AS t
           ON t.worktree_id = target.value`
    )
    .all(worktreeJson) as WorkerTerminalHoldRow[]

  if (
    localDispatches.length === 0 &&
    remoteAttachments.length === 0 &&
    worktreeTerminals.length === 0
  ) {
    return null
  }

  const dispatchIdsByWorktree = new Map<string, Set<string>>()
  const allDispatchIds = new Set<string>()
  const noteDispatch = (worktreeId: string, dispatchId: string): void => {
    allDispatchIds.add(dispatchId)
    let set = dispatchIdsByWorktree.get(worktreeId)
    if (!set) {
      set = new Set<string>()
      dispatchIdsByWorktree.set(worktreeId, set)
    }
    set.add(dispatchId)
  }
  for (const row of localDispatches) {
    noteDispatch(row.worktree_id, row.dispatch_id)
  }
  for (const row of remoteAttachments) {
    noteDispatch(row.worktree_id, row.dispatch_id)
  }
  for (const row of worktreeTerminals) {
    if (row.worktree_id) {
      noteDispatch(row.worktree_id, row.origin_dispatch_id)
      noteDispatch(row.worktree_id, row.owner_dispatch_id)
    }
  }

  const dispatchJson = JSON.stringify([...allDispatchIds])
  let dispatchTerminals: WorkerTerminalHoldRow[] = []
  if (allDispatchIds.size > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects these exact columns.
    dispatchTerminals = db.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_HOLD_COLUMNS_SQL}
           FROM json_each(?) AS target
           CROSS JOIN worker_terminal_resources AS t
             ON t.owner_dispatch_id = target.value
         UNION
         SELECT ${WORKER_TERMINAL_HOLD_COLUMNS_SQL}
           FROM json_each(?) AS target
           CROSS JOIN worker_terminal_resources AS t
             ON t.origin_dispatch_id = target.value`
      )
      .all(dispatchJson, dispatchJson) as WorkerTerminalHoldRow[]
  }

  const dispatchMetaById = new Map<string, DispatchMetaRow>()
  const pendingQuestionDispatches = new Set<string>()
  const unreadReportDispatches = new Set<string>()
  const unreadReportHandles = new Set<string>()
  if (allDispatchIds.size > 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query selects these exact columns.
    const metaRows = db.db
      .prepare(
        `SELECT d.id, d.run_id, d.status, d.assignee_handle, d.assignee_orca_session_id,
                d.creator_orca_session_id, d.origin_ref, d.host_scope, d.created_at, d.completed_at,
                r.coordinator_orca_session_id
           FROM json_each(?) AS target
           CROSS JOIN dispatch_contexts AS d ON d.id = target.value
           LEFT JOIN runs AS r ON r.id = d.run_id`
      )
      .all(dispatchJson) as DispatchMetaRow[]
    for (const row of metaRows) {
      dispatchMetaById.set(row.id, row)
    }
    for (const row of db.db
      .prepare(
        `SELECT DISTINCT q.dispatch_id
           FROM json_each(?) AS target
           CROSS JOIN question_threads AS q INDEXED BY idx_questions_dispatch_status
             ON q.dispatch_id = target.value AND q.status = 'pending'`
      )
      .all(dispatchJson)) {
      pendingQuestionDispatches.add(String(row.dispatch_id))
    }
    for (const row of db.db
      .prepare(
        `SELECT DISTINCT q.dispatch_id
           FROM json_each(?) AS target
           CROSS JOIN remote_questions AS q INDEXED BY idx_remote_questions_dispatch_status
             ON q.dispatch_id = target.value AND q.status = 'pending'`
      )
      .all(dispatchJson)) {
      pendingQuestionDispatches.add(String(row.dispatch_id))
    }
    for (const row of db.db
      .prepare(
        `SELECT DISTINCT r.dispatch_id
           FROM json_each(?) AS target
           CROSS JOIN federation_relay_items AS r INDEXED BY idx_federation_relay_unacked
             ON r.direction = 'to_home' AND r.dispatch_id = target.value
          WHERE r.acked_at IS NULL`
      )
      .all(dispatchJson)) {
      unreadReportDispatches.add(String(row.dispatch_id))
    }
    // Pinned to unread_worker_report_dispatches PK so read/status history is never walked.
    for (const row of db.db
      .prepare(
        `SELECT DISTINCT u.dispatch_id
           FROM json_each(?) AS target
           CROSS JOIN unread_worker_report_dispatches AS u
             ON u.dispatch_id = target.value
           LEFT JOIN messages AS m ON unlikely(m.id = u.message_id)
          WHERE m.id IS NULL
             OR NOT (${closedUnanswerablePeerQuestionSql('AND +q.dispatch_id = u.dispatch_id')})`
      )
      .all(dispatchJson)) {
      unreadReportDispatches.add(String(row.dispatch_id))
    }
    const senderHandles = collectSenderHandles(
      allDispatchIds,
      dispatchMetaById,
      localDispatches,
      remoteAttachments
    )
    if (senderHandles.size > 0) {
      // Pinned to idx_messages_unread_worker_reports so unrelated unread 'status' rows are never visited.
      for (const row of db.db
        .prepare(
          `SELECT DISTINCT m.from_handle
             FROM json_each(?) AS target
             CROSS JOIN messages AS m INDEXED BY idx_messages_unread_worker_reports
               ON m.from_handle = target.value
            WHERE m.read = 0
              AND m.delivery_contract <> 'audit_only'
              AND m.type IN ${UNREAD_REPORT_TYPES_SQL}
              AND NOT (${closedUnanswerablePeerQuestionSql()})`
        )
        .all(JSON.stringify([...senderHandles]))) {
        unreadReportHandles.add(String(row.from_handle))
      }
    }
  }

  const unheldExternalTerminalIds = findUnheldExternalWorkerTerminalIds(db, [
    ...worktreeTerminals,
    ...dispatchTerminals
  ])

  return {
    localDispatches,
    remoteAttachments,
    worktreeTerminals,
    dispatchTerminals,
    dispatchMetaById,
    dispatchIdsByWorktree,
    pendingQuestionDispatches,
    unreadReportDispatches,
    unreadReportHandles,
    unheldExternalTerminalIds
  }
}

function collectSenderHandles(
  allDispatchIds: ReadonlySet<string>,
  dispatchMetaById: ReadonlyMap<string, DispatchMetaRow>,
  localDispatches: readonly LocalDispatchRow[],
  remoteAttachments: readonly RemoteAttachmentRow[]
): Set<string> {
  const handles = new Set<string>()
  for (const dispatchId of allDispatchIds) {
    handles.add(`dispatch:${dispatchId}`)
    const meta = dispatchMetaById.get(dispatchId)
    if (meta?.assignee_handle) {
      handles.add(meta.assignee_handle)
    }
    if (meta?.assignee_orca_session_id && isOrcaSessionId(meta.assignee_orca_session_id)) {
      handles.add(formatOrcaSessionAddress(meta.assignee_orca_session_id))
    }
  }
  for (const row of [...localDispatches, ...remoteAttachments]) {
    if (row.terminal_handle) {
      handles.add(row.terminal_handle)
    }
  }
  return handles
}
