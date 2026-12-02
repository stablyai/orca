import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow, WorkerReportOutcome } from '../../db/orchestration-records'
import { workerReportObservation } from '../reports/worker-report-observation'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { openDispatchForResend, workerDoneResendCommand } from './worker-done-resend'

// Pane break-out changes tab ids; unparseable legacy keys support exact equality only.
function isSamePane(assigneePaneKey: string, senderPaneKey: string): boolean {
  if (assigneePaneKey === senderPaneKey) {
    return true
  }
  const assigneeLeaf = parsePaneKey(assigneePaneKey)?.leafId
  const senderLeaf = parsePaneKey(senderPaneKey)?.leafId
  return Boolean(assigneeLeaf && senderLeaf && assigneeLeaf === senderLeaf)
}

export function hasLifecycleAuthority(
  dispatch: { assignee_handle: string | null; assignee_pane_key: string | null },
  msg: MessageRow
): boolean {
  if (dispatch.assignee_pane_key) {
    return Boolean(
      msg.sender_pane_key && isSamePane(dispatch.assignee_pane_key, msg.sender_pane_key)
    )
  }
  // Legacy rows require the recorded handle; payload knowledge alone grants no authority.
  return dispatch.assignee_handle === msg.from_handle
}

/** The sender the home's relay import stores a federated Dispatch's reports under. */
export function isFederatedRelaySender(
  db: OrchestrationDb,
  dispatchId: string,
  from: string,
  paneKey: string | null | undefined
): boolean {
  return (
    from === `dispatch:${dispatchId}` &&
    !paneKey &&
    db.getFederatedDispatch(dispatchId) !== undefined
  )
}

export type LifecycleReconciliationResult =
  | { action: 'ignored' }
  // Suppressed mail is already read and must not wake waiters; ignored mail still needs delivery.
  | { action: 'suppressed' }
  | LifecycleRejectionResult
  | { action: 'completed'; taskId: string; dispatchId: string; autoReleaseAt?: string }
  | { action: 'failed'; taskId: string; dispatchId: string; autoReleaseAt?: string }
  | { action: 'heartbeat_recorded'; dispatchId: string }

export type LifecycleRejectionCode =
  | 'sender_not_assignee'
  | 'invalid_payload'
  | 'missing_task_id'
  | 'missing_dispatch_id'
  | 'invalid_outcome'
  | 'unknown_task'
  | 'unknown_dispatch'
  | 'task_dispatch_mismatch'
  | 'inactive_dispatch'
  | 'stale_dispatch'

export type LifecycleRejectionResult = {
  action: 'rejected'
  code: LifecycleRejectionCode
  reason: string
}

type LogFn = (msg: string) => void

const noopLog: LogFn = () => {}

function parseObjectPayload(msg: MessageRow, onInvalidJson: () => void): Record<string, unknown> {
  if (!msg.payload) {
    return {}
  }

  try {
    const parsed: unknown = JSON.parse(msg.payload)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    onInvalidJson()
    return {}
  } catch {
    onInvalidJson()
    return {}
  }
}

function getPersistedLifecycleRejection(
  payload: Record<string, unknown>
): LifecycleRejectionResult | undefined {
  const rejection = payload._orcaLifecycleRejection
  if (
    !rejection ||
    typeof rejection !== 'object' ||
    typeof (rejection as { code?: unknown }).code !== 'string' ||
    typeof (rejection as { reason?: unknown }).reason !== 'string'
  ) {
    return undefined
  }
  // Reject the reserved persistence marker even when a caller supplies it.
  return {
    action: 'rejected',
    code: (rejection as { code: LifecycleRejectionCode }).code,
    reason: (rejection as { reason: string }).reason
  }
}

export function reconcileLifecycleMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: LogFn = noopLog
): LifecycleReconciliationResult {
  switch (msg.type) {
    case 'worker_done':
      return reconcileWorkerDoneMessage(db, msg, onLog)
    case 'heartbeat':
      return reconcileHeartbeatMessage(db, msg, onLog)
    case 'status':
    case 'dispatch':
    case 'merge_ready':
    case 'escalation':
    case 'handoff':
    case 'decision_gate':
    case 'question':
      return { action: 'ignored' }
  }
}

function reconcileHeartbeatMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: LogFn
): LifecycleReconciliationResult {
  if (!msg.payload) {
    onLog(`Heartbeat from ${msg.from_handle} missing payload; ignored`)
    return { action: 'ignored' }
  }

  const payload = parseObjectPayload(msg, () => {
    onLog(`Heartbeat from ${msg.from_handle} has invalid JSON payload; ignored`)
  })
  const persistedRejection = getPersistedLifecycleRejection(payload)
  if (persistedRejection) {
    // Send-path reconciliation has no logger, so reread must surface the rejection.
    onLog(`Heartbeat rejected: ${persistedRejection.reason}`)
    return persistedRejection
  }
  const dispatchId = payload.dispatchId
  if (typeof dispatchId !== 'string' || dispatchId.length === 0) {
    onLog(`Heartbeat from ${msg.from_handle} missing dispatchId; ignored`)
    return { action: 'ignored' }
  }

  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch || dispatch.status !== 'dispatched') {
    // Late heartbeats remain auditable but must not advertise obsolete liveness.
    onLog(`Heartbeat for inactive dispatch ${dispatchId} suppressed`)
    return { action: 'suppressed' }
  }

  if (!hasLifecycleAuthority(dispatch, msg)) {
    // A wrong-pane timer must not mask the actual assignee's stall.
    const reason = buildLifecycleAuthorityRejectionReason(dispatchId, dispatch, msg)
    onLog(`Heartbeat rejected: ${reason}`)
    db.convertLifecycleMessageToRejection(msg.id, 'sender_not_assignee', reason)
    return { action: 'rejected', code: 'sender_not_assignee', reason }
  }

  // Update only this Dispatch so old heartbeats cannot mask a hung retry.
  db.recordHeartbeat(dispatchId, msg.created_at)
  return { action: 'heartbeat_recorded', dispatchId }
}

function reconcileWorkerDoneMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: LogFn
): LifecycleReconciliationResult {
  onLog(`Worker done: ${msg.from_handle} — ${msg.subject}`)

  let invalidPayload = false
  const payload = parseObjectPayload(msg, () => {
    invalidPayload = true
    onLog(`Warning: invalid payload in worker_done from ${msg.from_handle}`)
  })
  const persistedRejection = getPersistedLifecycleRejection(payload)
  if (persistedRejection) {
    // Send-path reconciliation has no logger, so reread must surface the rejection.
    onLog(`Warning: worker_done rejected: ${persistedRejection.reason}`)
    return persistedRejection
  }
  if (invalidPayload || !msg.payload) {
    return rejectLifecycleMessage(
      db,
      msg,
      'invalid_payload',
      'worker_done requires a JSON object payload.',
      onLog
    )
  }

  const rejectWithResendHint = (code: LifecycleRejectionCode, requirement: string) =>
    rejectLifecycleMessage(db, msg, code, workerDoneRejectionReason(db, msg, requirement), onLog)

  const taskId = payload.taskId
  if (typeof taskId !== 'string' || taskId.length === 0) {
    return rejectWithResendHint('missing_task_id', '--task-id')
  }

  const dispatchId = payload.dispatchId
  if (typeof dispatchId !== 'string' || dispatchId.length === 0) {
    return rejectWithResendHint('missing_dispatch_id', '--dispatch-id')
  }

  const outcome = payload.outcome
  if (outcome !== 'succeeded' && outcome !== 'failed') {
    return rejectWithResendHint('invalid_outcome', '--outcome succeeded or --outcome failed')
  }

  // Task id alone cannot authorize completion across racing retries.
  const dispatch = db.getDispatchContextById(dispatchId)
  // A paired server's own worker: the server settles it, and a follow-up it started has a Task only there.
  if (!dispatch && getRemoteDispatch(db, dispatchId)?.task_id === taskId) {
    return { action: 'ignored' }
  }
  const task = db.getTask(taskId)
  if (!task) {
    return rejectLifecycleMessage(
      db,
      msg,
      'unknown_task',
      `worker_done references unknown task ${taskId}.`,
      onLog
    )
  }
  if (!dispatch) {
    return rejectLifecycleMessage(
      db,
      msg,
      'unknown_dispatch',
      `worker_done references unknown dispatch ${dispatchId}.`,
      onLog
    )
  }
  if (dispatch.task_id !== taskId) {
    return rejectLifecycleMessage(
      db,
      msg,
      'task_dispatch_mismatch',
      `worker_done dispatch ${dispatchId} belongs to ${dispatch.task_id}, not ${taskId}.`,
      onLog
    )
  }
  if (isFederatedRelaySender(db, dispatchId, msg.from_handle, msg.sender_pane_key)) {
    return { action: 'ignored' }
  }
  if (!hasLifecycleAuthority(dispatch, msg)) {
    const reason = buildLifecycleAuthorityRejectionReason(dispatchId, dispatch, msg)
    onLog(`Warning: worker_done rejected: ${reason}`)
    db.convertLifecycleMessageToRejection(msg.id, 'sender_not_assignee', reason)
    return { action: 'rejected', code: 'sender_not_assignee', reason }
  }
  // The send may release the DB lock before coordinator wake; reread must still observe completion.
  const filesModified =
    Array.isArray(payload.filesModified) &&
    payload.filesModified.every((file) => typeof file === 'string')
      ? payload.filesModified
      : []

  const result = JSON.stringify({
    provenance: 'worker_report',
    outcome,
    messageId: msg.id,
    reportedBy: msg.from_handle,
    subject: msg.subject,
    body: msg.body,
    completedBy: msg.from_handle,
    filesModified,
    reportPath: typeof payload.reportPath === 'string' ? payload.reportPath : null,
    completedAt: new Date().toISOString()
  })
  const settlement = db.settleWorkerReport({
    taskId,
    dispatchId,
    outcome: outcome as WorkerReportOutcome,
    result,
    observation: workerReportObservation(msg)
  })
  if (settlement.action === 'rejected') {
    return rejectLifecycleMessage(db, msg, settlement.code, settlement.reason, onLog)
  }
  const autoReleaseAt = db.getLiveWorkerTerminalAutoReleaseAt(dispatchId) ?? undefined

  if (outcome === 'failed') {
    onLog(`Task ${taskId} failed by worker report`)
    return { action: 'failed', taskId, dispatchId, autoReleaseAt }
  }
  onLog(`Task ${taskId} completed by worker report`)
  return { action: 'completed', taskId, dispatchId, autoReleaseAt }
}

// The open Dispatch is only a hint: the resent report must name its ids itself (#9650).
function workerDoneRejectionReason(
  db: OrchestrationDb,
  msg: MessageRow,
  requirement: string
): string {
  const open = openDispatchForResend(db, msg.from_handle, msg.sender_pane_key)
  const command = workerDoneResendCommand(msg.from_handle, open)
  return open
    ? `worker_done requires ${requirement}. Your open Dispatch is ${open.id} (task ${open.task_id}). If this report is for task ${open.task_id}, resend with your Orca CLI's ${command}.`
    : `worker_done requires ${requirement}. Resend with your Orca CLI's ${command}, using the ids from your Dispatch prompt.`
}

function rejectLifecycleMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  code: LifecycleRejectionCode,
  reason: string,
  onLog: LogFn
): LifecycleRejectionResult {
  onLog(`Warning: ${msg.type} rejected: ${reason}`)
  db.convertLifecycleMessageToRejection(msg.id, code, reason)
  return { action: 'rejected', code, reason }
}

function buildLifecycleAuthorityRejectionReason(
  dispatchId: string,
  dispatch: { assignee_handle: string | null; assignee_pane_key: string | null },
  msg: MessageRow
): string {
  return (
    `dispatch ${dispatchId} expected handle ${dispatch.assignee_handle ?? '<unknown>'}, ` +
    `pane ${dispatch.assignee_pane_key ?? '<legacy>'}; received handle ${msg.from_handle}, ` +
    `pane ${msg.sender_pane_key ?? '<missing>'}`
  )
}
