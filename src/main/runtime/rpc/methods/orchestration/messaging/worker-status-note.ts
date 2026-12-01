// A worker's `send --type status` to its own coordinator (run or creator dispatch) records a
// passive progress note on its dispatch instead of inserting waking mail.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_PROGRESS_NOTE_MAX } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { dispatchReportMailbox } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import type { SendRecipientWarning } from './recipient-routing'

export type WorkerStatusNoteReceipt = {
  recorded: {
    taskId: string
    dispatchId: string
    progressNote: string
    progressUpdatedAt?: string
  }
  /** Empty, so an older CLI that knows only sent mail prints this receipt's `next` too. */
  messages: []
  recipients: 0
  next: string
  warnings?: SendRecipientWarning[]
}

/** Combine a status subject and optional body into a single bounded passive progress note. */
export function formatWorkerStatusNote(subject: string, body?: string): string {
  const cleanSubject = subject.replace(/\s+/g, ' ').trim()
  const cleanBody = body?.replace(/\s+/g, ' ').trim() ?? ''
  const combined =
    cleanBody && cleanBody !== cleanSubject
      ? cleanSubject
        ? `${cleanSubject}: ${cleanBody}`
        : cleanBody
      : cleanSubject
  if (combined.length <= ORCHESTRATION_PROGRESS_NOTE_MAX) {
    return combined
  }
  return `${sliceAtCodeUnitLimit(combined, ORCHESTRATION_PROGRESS_NOTE_MAX - 1)}\u2026`
}

function sameOrcaSession(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false
  }
  const sessionA = parseOrcaSessionAddress(a) ?? (isOrcaSessionId(a) ? a : null)
  const sessionB = parseOrcaSessionAddress(b) ?? (isOrcaSessionId(b) ? b : null)
  if (!sessionA || !sessionB) {
    return false
  }
  return canonicalOrcaSessionId(sessionA) === canonicalOrcaSessionId(sessionB)
}

/** Whether `to` addresses the worker's own coordinator (its Run, creator Dispatch, or creator chat/terminal). */
export function isWorkerOwnCoordinatorTarget(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  to: string
): boolean {
  if (to === `run:${dispatch.run_id}` || to === dispatchReportMailbox(db, dispatch)) {
    return true
  }
  if (dispatch.creator_dispatch_id && to === `dispatch:${dispatch.creator_dispatch_id}`) {
    return true
  }
  if (dispatch.creator_handle && to === dispatch.creator_handle) {
    return true
  }
  if (sameOrcaSession(to, dispatch.creator_orca_session_id)) {
    return true
  }
  const run = db.getRun(dispatch.run_id)
  if (!run) {
    return false
  }
  if (run.coordinator_handle && to === run.coordinator_handle) {
    return true
  }
  return sameOrcaSession(to, run.coordinator_orca_session_id)
}

/** Record an active worker's status mail to its own coordinator as a passive progress note,
 *  without inserting mail or waking the coordinator. Returns null for any other send. */
export function recordWorkerStatusNoteIfOwnCoordinator(args: {
  db: OrchestrationDb
  dispatchId: string | undefined
  from: string
  senderPaneKey: string | undefined
  to: string
  params: { type?: string; subject: string; body?: string; payload?: string }
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  withSendWarnings: <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }
}): WorkerStatusNoteReceipt | null {
  const { db, dispatchId, from, senderPaneKey, to, params } = args
  if ((params.type ?? 'status') !== 'status') {
    return null
  }
  const byId = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
  const dispatch =
    byId && isDispatchAssignee(byId, from, senderPaneKey)
      ? byId
      : db.getActiveDispatchForIdentity(from, senderPaneKey)
  if (!dispatch || dispatch.status !== 'dispatched') {
    return null
  }
  if (!isDispatchAssignee(dispatch, from, senderPaneKey)) {
    return null
  }
  if (!isWorkerOwnCoordinatorTarget(db, dispatch, to)) {
    return null
  }
  const note = formatWorkerStatusNote(params.subject, params.body)
  const updated = db.recordWorkerProgress({ dispatchId: dispatch.id, note })
  const progressUpdatedAt =
    exposeUtcTimestamp(updated.progress_updated_at) ?? updated.progress_updated_at ?? undefined
  const receipt: WorkerStatusNoteReceipt = args.withSendWarnings({
    recorded: {
      taskId: dispatch.task_id,
      dispatchId: dispatch.id,
      progressNote: updated.progress_note ?? note,
      ...(progressUpdatedAt ? { progressUpdatedAt } : {})
    },
    messages: [],
    recipients: 0,
    next: `Recorded as passive progress note on task ${dispatch.task_id}; NOT delivered as mail and did not wake your coordinator. Use \`orca orchestration task-update --note "..."\` for passive updates, or send \`--type question\`, \`--type escalation\`, or \`--type worker_done\` when your coordinator must act.`
  })
  args.recordMutationReceipt?.(receipt)
  return receipt
}
