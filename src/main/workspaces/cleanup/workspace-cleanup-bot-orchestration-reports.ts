import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

export type OrchestrationBotCleanupSnapshot = {
  readFailed: boolean
  workerCreatedAt: Map<string, number>
  workerReleased: Set<string>
  workerHeld: Set<string>
  localBotStarterWorktrees: Set<string>
  crossHostWorkerWorktrees: Set<string>
  dispatchesByWorktree: Map<string, Set<string>>
  sessionsByWorktree: Map<string, Set<string>>
  itemUidsByWorktree: Map<string, Set<string>>
  pendingQuestionDispatches: Set<string>
  queuedReportDispatches: Set<string>
  followUpParents: Map<string, string>
}

export function emptyOrchestrationBotCleanupSnapshot(
  readFailed = false
): OrchestrationBotCleanupSnapshot {
  return {
    readFailed,
    workerCreatedAt: new Map(),
    workerReleased: new Set(),
    workerHeld: new Set(),
    localBotStarterWorktrees: new Set(),
    crossHostWorkerWorktrees: new Set(),
    dispatchesByWorktree: new Map(),
    sessionsByWorktree: new Map(),
    itemUidsByWorktree: new Map(),
    pendingQuestionDispatches: new Set(),
    queuedReportDispatches: new Set(),
    followUpParents: new Map()
  }
}

const REPORT_MESSAGE_TYPES_SQL =
  "('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate')"

/** Non-breaking indexes so scoped bot cleanup lookups never scan full orchestration history. */
export const WORKSPACE_CLEANUP_ORCHESTRATION_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_worktree
    ON worker_terminal_resources(worktree_id) WHERE worktree_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_owner
    ON worker_terminal_resources(owner_dispatch_id);
  CREATE INDEX IF NOT EXISTS idx_messages_unread_from_handle
    ON messages(from_handle, type) WHERE read = 0;
  CREATE INDEX IF NOT EXISTS idx_messages_unread_reports
    ON messages(id) WHERE read = 0 AND type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate');
  CREATE INDEX IF NOT EXISTS idx_deliveries_run_outstanding
    ON deliveries(run_id) WHERE status = 'outstanding';
`

export function expandOrchestrationDispatchChain(
  dispatchIds: ReadonlySet<string>,
  followUpParents: ReadonlyMap<string, string>,
  maxDepth = 32
): Set<string> {
  const chain = new Set<string>(dispatchIds)
  for (const id of dispatchIds) {
    let current = followUpParents.get(id)
    let depth = 0
    while (current && !chain.has(current) && depth < maxDepth) {
      chain.add(current)
      current = followUpParents.get(current)
      depth += 1
    }
  }
  return chain
}

export function addToOrchestrationSetMap(
  map: Map<string, Set<string>>,
  key: string,
  value: string
): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(value)
}

export function orchestrationTableExists(db: OrchestrationDb, name: string): boolean {
  return Boolean(
    db.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  )
}

export function parseOrchestrationStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : []
  } catch {
    return []
  }
}

/** Collects dispatch IDs (scoped to matched dispatches) with pending questions or unread/un-acked reports. */
export function collectOrchestrationPendingQuestionsAndReports(args: {
  db: OrchestrationDb
  localRows: readonly { dispatch_id: string; run_id: string | null }[]
  remoteRows: readonly { dispatch_id: string }[]
  peerRunConversationByRunId: ReadonlyMap<string, string>
  dispatchesByFromHandle: ReadonlyMap<string, Set<string>>
  pendingQuestionDispatches: Set<string>
  queuedReportDispatches: Set<string>
}): void {
  const {
    db,
    localRows,
    remoteRows,
    peerRunConversationByRunId,
    dispatchesByFromHandle,
    pendingQuestionDispatches,
    queuedReportDispatches
  } = args
  const dispatchIds = [
    ...new Set([
      ...localRows.map((row) => row.dispatch_id),
      ...remoteRows.map((row) => row.dispatch_id)
    ])
  ]
  if (dispatchIds.length === 0) {
    return
  }
  const dispatchIdsJson = JSON.stringify(dispatchIds)
  for (const table of ['question_threads', 'remote_questions']) {
    if (!orchestrationTableExists(db, table)) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
    const rows = db.db
      .prepare(
        `SELECT DISTINCT dispatch_id FROM ${table}
          WHERE status = 'pending' AND dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all(dispatchIdsJson) as { dispatch_id: string }[]
    for (const row of rows) {
      pendingQuestionDispatches.add(row.dispatch_id)
    }
  }
  if (orchestrationTableExists(db, 'messages')) {
    const hasProvenance = orchestrationTableExists(db, 'message_dispatch_provenance')
    const fromHandlesJson = JSON.stringify([...dispatchesByFromHandle.keys()])
    // Dual-probe (<256 unread reports): drive from unread reports when sparse (skips 100k read history) or from provenance when dense (skips 100k unrelated unread reports).
    const unreadReportProbe = hasProvenance
      ? db.db
          .prepare(
            `SELECT 1 FROM messages WHERE read = 0 AND type IN ${REPORT_MESSAGE_TYPES_SQL} LIMIT 256`
          )
          .all()
      : []
    const driveFromUnread = unreadReportProbe.length < 256
    const provenanceBranch = driveFromUnread
      ? `SELECT m.from_handle, p.dispatch_id AS provenance_dispatch_id
           FROM messages m
           CROSS JOIN message_dispatch_provenance p ON p.message_id = m.id
          WHERE m.read = 0 AND m.type IN ${REPORT_MESSAGE_TYPES_SQL}
            AND p.dispatch_id IN (SELECT value FROM json_each(?))`
      : `SELECT m.from_handle, p.dispatch_id AS provenance_dispatch_id
           FROM message_dispatch_provenance p
           CROSS JOIN messages m ON m.id = p.message_id
          WHERE p.dispatch_id IN (SELECT value FROM json_each(?))
            AND m.read = 0 AND m.type IN ${REPORT_MESSAGE_TYPES_SQL}`
    const sql = hasProvenance
      ? `${provenanceBranch}
         UNION
         SELECT m.from_handle, NULL AS provenance_dispatch_id
           FROM messages m
          WHERE m.read = 0 AND m.from_handle IN (SELECT value FROM json_each(?))
            AND m.type IN ${REPORT_MESSAGE_TYPES_SQL}`
      : `SELECT from_handle, NULL AS provenance_dispatch_id
           FROM messages
          WHERE read = 0 AND from_handle IN (SELECT value FROM json_each(?))
            AND type IN ${REPORT_MESSAGE_TYPES_SQL}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects from_handle and provenance_dispatch_id.
    const unread = (
      hasProvenance
        ? db.db.prepare(sql).all(dispatchIdsJson, fromHandlesJson)
        : db.db.prepare(sql).all(fromHandlesJson)
    ) as { from_handle: string; provenance_dispatch_id: string | null }[]
    for (const msg of unread) {
      if (msg.provenance_dispatch_id) {
        queuedReportDispatches.add(msg.provenance_dispatch_id)
      }
      for (const dispatchId of dispatchesByFromHandle.get(msg.from_handle) ?? []) {
        queuedReportDispatches.add(dispatchId)
      }
    }
    if (orchestrationTableExists(db, 'deliveries') && hasProvenance) {
      const matchedRunIds = [
        ...new Set(localRows.map((row) => row.run_id).filter((id): id is string => id !== null))
      ]
      if (matchedRunIds.length > 0) {
        // Scoped to matched runs via idx_deliveries_run_outstanding so unrelated outstanding deliveries are never scanned.
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects message_ids JSON.
        const deliveries = db.db
          .prepare(
            `SELECT message_ids FROM deliveries
              WHERE status = 'outstanding' AND run_id IN (SELECT value FROM json_each(?))`
          )
          .all(JSON.stringify(matchedRunIds)) as { message_ids: string }[]
        const messageIds = deliveries.flatMap((row) =>
          parseOrchestrationStringArray(row.message_ids)
        )
        if (messageIds.length > 0) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
          const dispatches = db.db
            .prepare(
              `SELECT DISTINCT dispatch_id FROM message_dispatch_provenance
                WHERE dispatch_id IN (SELECT value FROM json_each(?))
                  AND message_id IN (SELECT value FROM json_each(?))`
            )
            .all(dispatchIdsJson, JSON.stringify(messageIds)) as { dispatch_id: string }[]
          for (const row of dispatches) {
            queuedReportDispatches.add(row.dispatch_id)
          }
        }
      }
    }
  }
  if (orchestrationTableExists(db, 'federation_relay_items')) {
    const relayKeys = new Set(dispatchIds)
    for (const row of localRows) {
      const convId = row.run_id ? peerRunConversationByRunId.get(row.run_id) : undefined
      if (convId) {
        relayKeys.add(convId)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
    const unacked = new Set(
      (
        db.db
          .prepare(
            `SELECT DISTINCT dispatch_id FROM federation_relay_items
              WHERE direction = 'to_home' AND acked_at IS NULL
                AND dispatch_id IN (SELECT value FROM json_each(?))`
          )
          .all(JSON.stringify([...relayKeys])) as { dispatch_id: string }[]
      ).map((row) => row.dispatch_id)
    )
    if (unacked.size > 0) {
      for (const row of remoteRows) {
        if (unacked.has(row.dispatch_id)) {
          queuedReportDispatches.add(row.dispatch_id)
        }
      }
      for (const row of localRows) {
        const convId = row.run_id ? peerRunConversationByRunId.get(row.run_id) : undefined
        if (unacked.has(row.dispatch_id) || (convId && unacked.has(convId))) {
          queuedReportDispatches.add(row.dispatch_id)
        }
      }
    }
  }
}
