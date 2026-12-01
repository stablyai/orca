import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

const REPORT_MESSAGE_TYPES_SQL =
  "('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate')"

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

/** Collects dispatch IDs with pending owner/worker questions or unread/un-acked reports. */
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
  for (const table of ['question_threads', 'remote_questions']) {
    if (!orchestrationTableExists(db, table)) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
    const rows = db.db
      .prepare(`SELECT DISTINCT dispatch_id FROM ${table} WHERE status = 'pending'`)
      .all() as { dispatch_id: string }[]
    for (const row of rows) {
      pendingQuestionDispatches.add(row.dispatch_id)
    }
  }
  if (orchestrationTableExists(db, 'messages')) {
    const hasProvenance = orchestrationTableExists(db, 'message_dispatch_provenance')
    const sql = hasProvenance
      ? `SELECT m.from_handle, p.dispatch_id AS provenance_dispatch_id
           FROM messages m
           LEFT JOIN message_dispatch_provenance p ON p.message_id = m.id
          WHERE m.read = 0 AND m.type IN ${REPORT_MESSAGE_TYPES_SQL}`
      : `SELECT from_handle, NULL AS provenance_dispatch_id
           FROM messages WHERE read = 0 AND type IN ${REPORT_MESSAGE_TYPES_SQL}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects from_handle and provenance_dispatch_id.
    const unread = db.db.prepare(sql).all() as {
      from_handle: string
      provenance_dispatch_id: string | null
    }[]
    for (const msg of unread) {
      if (msg.provenance_dispatch_id) {
        queuedReportDispatches.add(msg.provenance_dispatch_id)
      }
      for (const dispatchId of dispatchesByFromHandle.get(msg.from_handle) ?? []) {
        queuedReportDispatches.add(dispatchId)
      }
    }
    if (orchestrationTableExists(db, 'deliveries') && hasProvenance) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects message_ids JSON.
      const deliveries = db.db
        .prepare("SELECT message_ids FROM deliveries WHERE status = 'outstanding'")
        .all() as { message_ids: string }[]
      const messageIds = deliveries.flatMap((row) => parseOrchestrationStringArray(row.message_ids))
      if (messageIds.length > 0) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
        const dispatches = db.db
          .prepare(
            `SELECT DISTINCT dispatch_id FROM message_dispatch_provenance
              WHERE message_id IN (SELECT value FROM json_each(?))`
          )
          .all(JSON.stringify(messageIds)) as { dispatch_id: string }[]
        for (const row of dispatches) {
          queuedReportDispatches.add(row.dispatch_id)
        }
      }
    }
  }
  if (orchestrationTableExists(db, 'federation_relay_items')) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
    const unacked = new Set(
      (
        db.db
          .prepare(
            "SELECT DISTINCT dispatch_id FROM federation_relay_items WHERE direction = 'to_home' AND acked_at IS NULL"
          )
          .all() as { dispatch_id: string }[]
      ).map((row) => row.dispatch_id)
    )
    if (unacked.size > 0) {
      for (const row of remoteRows) {
        if (unacked.has(row.dispatch_id)) {
          queuedReportDispatches.add(row.dispatch_id)
        }
      }
      for (const row of localRows) {
        const conversationId = row.run_id ? peerRunConversationByRunId.get(row.run_id) : undefined
        if (unacked.has(row.dispatch_id) || (conversationId && unacked.has(conversationId))) {
          queuedReportDispatches.add(row.dispatch_id)
        }
      }
    }
  }
}
