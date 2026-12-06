import type { OrchestrationDb } from '../orchestration-db'
import {
  isSystemReportId,
  isWorkerReportCandidate,
  OUTBOUND_REPORT_TYPES,
  parseJsonRecord,
  readWorkerOutboundCandidates,
  sentByDispatchWorker,
  type OutboundReportTarget
} from './dispatch-outbound-coordinator-report'
import {
  coordinatorReach,
  coordinatorRecipients,
  latestConsumedCoordinatorMessage,
  parseDispatchUtcMs
} from './dispatch-read-mail'

/** When this Dispatch's worker last reported to its coordinator, at or before `atOrBefore` (epoch ms),
 *  in any turn: the reports `hasOutboundCoordinatorReport` counts, or a `worker_done` Orca rejected.
 *  Undefined when it sent none. `created_at` has whole seconds. */
export function lastCoordinatorReportAt(
  db: OrchestrationDb,
  target: OutboundReportTarget,
  atOrBefore: number
): number | undefined {
  if (target.kind === 'remote') {
    return lastRemoteReportAt(db, target.attachment.dispatch_id, atOrBefore)
  }
  const { dispatch } = target
  const latest = latestConsumedCoordinatorMessage(db, dispatch.id, {})
  const reachesCoordinator = coordinatorReach(
    db,
    dispatch,
    coordinatorRecipients(db, dispatch, latest?.from)
  )
  const { candidates, provenanceIds } = readWorkerOutboundCandidates(db, dispatch, 0)
  let last = lastRejectedReportAt(db, dispatch.id, atOrBefore)
  for (const candidate of candidates) {
    const sentAt = parseDispatchUtcMs(candidate.createdAt)
    if (!Number.isFinite(sentAt) || sentAt > atOrBefore || (last !== undefined && sentAt <= last)) {
      continue
    }
    if (
      isWorkerReportCandidate(db, dispatch.id, candidate) &&
      sentByDispatchWorker(dispatch, candidate, provenanceIds) &&
      reachesCoordinator(candidate.to)
    ) {
      last = sentAt
    }
  }
  return last
}

/** A rejected `worker_done` its worker's own handle sent: the coordinator holds it with its reason. */
function lastRejectedReportAt(
  db: OrchestrationDb,
  dispatchId: string,
  atOrBefore: number
): number | undefined {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch?.assignee_handle) {
    return undefined
  }
  const row = db.db
    .prepare(
      `SELECT created_at FROM messages
        WHERE from_handle = ?2 AND julianday(created_at) <= julianday(?4, 'unixepoch')
          AND type <> 'heartbeat' AND run_id = ?1 AND type = 'worker_done'
          AND json_valid(payload)
          AND json_extract(payload, '$.dispatchId') = ?3
          AND json_type(payload, '$._orcaLifecycleRejection.code') IS 'text'
        ORDER BY julianday(created_at) DESC LIMIT 1`
    )
    .get(dispatch.run_id, dispatch.assignee_handle, dispatchId, Math.floor(atOrBefore / 1000))
  const at = typeof row?.created_at === 'string' ? parseDispatchUtcMs(row.created_at) : Number.NaN
  return Number.isFinite(at) ? at : undefined
}

/** A paired worker's reports are the relay items it sent home, less Orca's own setup status. */
function lastRemoteReportAt(
  db: OrchestrationDb,
  dispatchId: string,
  atOrBefore: number
): number | undefined {
  let last: number | undefined
  for (const row of db.db
    .prepare(
      "SELECT message_id, kind, payload, created_at FROM federation_relay_items WHERE dispatch_id = ? AND direction = 'to_home'"
    )
    .all(dispatchId)) {
    const kind = typeof row.kind === 'string' ? row.kind : ''
    const id = typeof row.message_id === 'string' ? row.message_id : ''
    const at = typeof row.created_at === 'string' ? parseDispatchUtcMs(row.created_at) : Number.NaN
    if (
      OUTBOUND_REPORT_TYPES.has(kind) &&
      !isSystemReportId(id) &&
      Number.isFinite(at) &&
      at <= atOrBefore &&
      (last === undefined || at > last) &&
      !isSetupRelay(dispatchId, row.payload)
    ) {
      last = at
    }
  }
  return last
}

/** The setup-failed status `monitorFederatedSetup` relays as the Dispatch itself: the envelope the
 *  local filter drops (`isWorkerReportCandidate`). A payload this cannot read stays a report. */
function isSetupRelay(dispatchId: string, payload: unknown): boolean {
  const mail = parseJsonRecord(typeof payload === 'string' ? payload : null)
  const inner = mail?.payload
  return (
    mail?.from === `dispatch:${dispatchId}` &&
    typeof parseJsonRecord(typeof inner === 'string' ? inner : null)?.setupState === 'string'
  )
}
