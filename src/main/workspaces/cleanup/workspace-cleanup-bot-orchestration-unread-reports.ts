import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

const REPORT_MESSAGE_TYPES_SQL =
  "('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate')"

/** Collects dispatch IDs with unread orchestration report messages via lockstepped partial-index streaming. */
export function collectUnreadOrchestrationReportDispatches(args: {
  db: OrchestrationDb
  dispatchIdsJson: string
  dispatchesByFromHandle: ReadonlyMap<string, ReadonlySet<string>>
  hasProvenance: boolean
  queuedReportDispatches: Set<string>
}): void {
  const { db, dispatchIdsJson, dispatchesByFromHandle, hasProvenance, queuedReportDispatches } =
    args
  const recordFromHandle = (handle: string): void => {
    for (const dispatchId of dispatchesByFromHandle.get(handle) ?? []) {
      queuedReportDispatches.add(dispatchId)
    }
  }
  const hasReportIndex = Boolean(
    db.db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`)
      .get('idx_messages_unread_reports')
  )
  if (hasProvenance && hasReportIndex) {
    // Lockstep the report-only partial index against scoped provenance so neither 100k unread status rows nor 100k unrelated reports scan.
    const reportIter = db.db
      .prepare(
        `SELECT id, from_handle FROM messages INDEXED BY idx_messages_unread_reports
          WHERE read = 0 AND type IN ${REPORT_MESSAGE_TYPES_SQL}`
      )
      .iterate()
    const provIter = db.db
      .prepare(
        `SELECT message_id, dispatch_id FROM message_dispatch_provenance
          WHERE dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .iterate(dispatchIdsJson)
    const reports: { id: string; from_handle: string }[] = []
    const provs: { message_id: string; dispatch_id: string }[] = []
    let winner: 'report' | 'prov'
    try {
      for (;;) {
        const r = reportIter.next()
        if (r.done) {
          winner = 'report'
          break
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects id and from_handle.
        reports.push(r.value as { id: string; from_handle: string })
        const p = provIter.next()
        if (p.done) {
          winner = 'prov'
          break
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects message_id and dispatch_id.
        provs.push(p.value as { message_id: string; dispatch_id: string })
      }
    } finally {
      reportIter.return?.()
      provIter.return?.()
    }
    if (winner === 'report') {
      if (reports.length === 0) {
        return
      }
      for (const msg of reports) {
        recordFromHandle(msg.from_handle)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects dispatch_id.
      const matched = db.db
        .prepare(
          `SELECT DISTINCT dispatch_id FROM message_dispatch_provenance
            WHERE dispatch_id IN (SELECT value FROM json_each(?))
              AND message_id IN (SELECT value FROM json_each(?))`
        )
        .all(dispatchIdsJson, JSON.stringify(reports.map((m) => m.id))) as { dispatch_id: string }[]
      for (const row of matched) {
        queuedReportDispatches.add(row.dispatch_id)
      }
      return
    }
    if (provs.length > 0) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects id.
      const unreadIds = new Set(
        (
          db.db
            .prepare(
              `SELECT id FROM messages
                WHERE id IN (SELECT value FROM json_each(?))
                  AND read = 0 AND type IN ${REPORT_MESSAGE_TYPES_SQL}`
            )
            .all(JSON.stringify([...new Set(provs.map((p) => p.message_id))])) as { id: string }[]
        ).map((row) => row.id)
      )
      for (const p of provs) {
        if (unreadIds.has(p.message_id)) {
          queuedReportDispatches.add(p.dispatch_id)
        }
      }
    }
  } else if (hasProvenance) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects provenance_dispatch_id.
    const matched = db.db
      .prepare(
        `SELECT p.dispatch_id AS provenance_dispatch_id
           FROM message_dispatch_provenance p
           CROSS JOIN messages m ON m.id = p.message_id
          WHERE p.dispatch_id IN (SELECT value FROM json_each(?))
            AND m.read = 0 AND m.type IN ${REPORT_MESSAGE_TYPES_SQL}`
      )
      .all(dispatchIdsJson) as { provenance_dispatch_id: string }[]
    for (const row of matched) {
      queuedReportDispatches.add(row.provenance_dispatch_id)
    }
  }
  if (dispatchesByFromHandle.size === 0) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects from_handle.
  const byHandle = db.db
    .prepare(
      `SELECT DISTINCT from_handle FROM messages
        WHERE read = 0 AND from_handle IN (SELECT value FROM json_each(?))
          AND type IN ${REPORT_MESSAGE_TYPES_SQL}`
    )
    .all(JSON.stringify([...dispatchesByFromHandle.keys()])) as { from_handle: string }[]
  for (const row of byHandle) {
    recordFromHandle(row.from_handle)
  }
}
