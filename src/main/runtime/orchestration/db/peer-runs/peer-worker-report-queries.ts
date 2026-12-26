import type { PeerWorkerReport } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { RemoteServerPin } from '../remote-owned/remote-run-links'

export type ReportPosition = Pick<PeerWorkerReport, 'dispatchId' | 'messageId'>

// Keep nonmatches to advance the cursor. Prefer unique keys over stale stats and shared peer or dispatch indexes.
const REPORT_PAGE = `
  SELECT u.dispatch_id, u.message_id, pr.conversation_id, pr.home_run_id, pr.run_id, relay.sequence
    FROM page u
    LEFT JOIN dispatch_contexts d ON unlikely(d.id = u.dispatch_id)
    LEFT JOIN peer_runs pr ON unlikely(pr.run_id = d.run_id)
      AND pr.peer_fingerprint = ? AND pr.state = 'open'
    LEFT JOIN peer_mail_conversations c ON unlikely(c.conversation_id = pr.conversation_id)
      AND +c.peer_fingerprint = pr.peer_fingerprint AND c.role = 'peer'
    LEFT JOIN messages m ON unlikely(m.id = u.message_id)
      AND m.type = 'worker_done' AND m.to_handle = 'run:' || pr.run_id
    LEFT JOIN federation_relay_items relay ON unlikely(relay.dispatch_id = c.conversation_id)
      AND relay.direction = 'to_home' AND unlikely(relay.message_id = m.id)
      AND relay.kind = 'worker_mail' AND relay.acked_at IS NOT NULL
   ORDER BY u.dispatch_id, u.message_id`

export function readPeerWorkerReportPage(
  db: OrchestrationDbConnection,
  { peer, cursor, limit }: { peer: string; cursor?: ReportPosition; limit: number }
) {
  const rows = db.db
    .prepare(
      `WITH page AS (
        SELECT dispatch_id, message_id FROM unread_worker_report_dispatches
         WHERE (dispatch_id, message_id) > (?, ?)
         ORDER BY dispatch_id, message_id LIMIT ?
      ) ${REPORT_PAGE}`
    )
    .all(cursor?.dispatchId ?? '', cursor?.messageId ?? '', limit, peer)
  const reports: PeerWorkerReport[] = []
  for (const row of rows) {
    if (row.sequence !== null) {
      reports.push({
        dispatchId: String(row.dispatch_id),
        messageId: String(row.message_id),
        conversationId: String(row.conversation_id),
        homeRunId: String(row.home_run_id),
        peerRunId: String(row.run_id),
        sequence: Number(row.sequence)
      })
    }
  }
  const last = rows.at(-1)
  const next =
    last && rows.length === limit
      ? { dispatchId: String(last.dispatch_id), messageId: String(last.message_id) }
      : undefined
  return { reports, next }
}

// A skipped import can have a relay acknowledgment but no receipt from this Run's mailbox.
export function readConsumedWorkerReports(
  db: OrchestrationDbConnection,
  { pin, reports }: { pin: RemoteServerPin; reports: PeerWorkerReport[] }
): PeerWorkerReport[] {
  const lookup = db.db.prepare(
    `SELECT 1 FROM messages m
       JOIN message_dispatch_provenance p ON unlikely(p.message_id = m.id)
       JOIN remote_dispatches d ON unlikely(d.dispatch_id = p.dispatch_id)
       JOIN remote_run_links l ON unlikely(l.conversation_id = d.conversation_id)
      WHERE unlikely(m.id = ?) AND +p.dispatch_id = ?
        AND d.conversation_id = ? AND d.run_id = ?
        AND d.environment_id = ? AND m.run_id = d.run_id AND m.to_handle = 'run:' || d.run_id
        AND m.read = 1 AND m.type = 'worker_done' AND m.delivery_contract <> 'audit_only'
        AND l.run_id = d.run_id AND l.environment_id = d.environment_id AND l.state = 'open'
        AND l.peer_run_id = ? AND l.last_imported_sequence >= ?
        AND l.peer_fingerprint = ? AND l.home_fingerprint = ? AND l.pairing_revision IS ?`
  )
  return reports.filter((report) =>
    lookup.get(
      report.messageId,
      report.dispatchId,
      report.conversationId,
      report.homeRunId,
      pin.environment_id,
      report.peerRunId,
      report.sequence,
      pin.peer_fingerprint,
      pin.home_fingerprint,
      pin.pairing_revision
    )
  )
}

// Recheck each receipt against this peer and the current recipient inside the mailbox savepoint.
export function confirmedWorkerReportIds(
  db: OrchestrationDbConnection,
  peer: string,
  reports: PeerWorkerReport[]
): string[] {
  const lookup = db.db.prepare(
    `WITH page AS (
        SELECT dispatch_id, message_id FROM unread_worker_report_dispatches
         WHERE dispatch_id = ? AND message_id = ? LIMIT 1
      ) ${REPORT_PAGE}`
  )
  const ids: string[] = []
  for (const receipt of reports) {
    const row = lookup.get(receipt.dispatchId, receipt.messageId, peer)
    if (
      row?.sequence === receipt.sequence &&
      row.conversation_id === receipt.conversationId &&
      row.run_id === receipt.peerRunId &&
      row.home_run_id === receipt.homeRunId
    ) {
      ids.push(receipt.messageId)
    }
  }
  return ids
}
