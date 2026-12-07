import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import type {
  LifecycleReconciliationResult,
  LifecycleRejectionResult
} from './lifecycle-reconciliation'

type LogFn = (msg: string) => void

export function reconcileHeartbeatMessage(args: {
  db: OrchestrationDb
  msg: MessageRow
  onLog: LogFn
  parseObjectPayload: (msg: MessageRow, onInvalidJson: () => void) => Record<string, unknown>
  getPersistedLifecycleRejection: (
    payload: Record<string, unknown>
  ) => LifecycleRejectionResult | undefined
  hasLifecycleAuthority: (
    dispatch: { assignee_handle: string | null; assignee_pane_key: string | null },
    msg: MessageRow
  ) => boolean
  buildAuthorityRejectionReason: (
    dispatchId: string,
    dispatch: { assignee_handle: string | null; assignee_pane_key: string | null },
    msg: MessageRow
  ) => string
}): LifecycleReconciliationResult {
  const { db, msg, onLog } = args
  if (!msg.payload) {
    onLog(`Heartbeat from ${msg.from_handle} missing payload; ignored`)
    return { action: 'ignored' }
  }

  const payload = args.parseObjectPayload(msg, () => {
    onLog(`Heartbeat from ${msg.from_handle} has invalid JSON payload; ignored`)
  })
  const persistedRejection = args.getPersistedLifecycleRejection(payload)
  if (persistedRejection) {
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
    onLog(`Heartbeat for inactive dispatch ${dispatchId} suppressed`)
    return { action: 'suppressed' }
  }

  if (!args.hasLifecycleAuthority(dispatch, msg)) {
    const reason = args.buildAuthorityRejectionReason(dispatchId, dispatch, msg)
    onLog(`Heartbeat rejected: ${reason}`)
    db.convertLifecycleMessageToRejection(msg.id, 'sender_not_assignee', reason)
    return { action: 'rejected', code: 'sender_not_assignee', reason }
  }

  db.recordHeartbeat(dispatchId, msg.created_at)
  return { action: 'heartbeat_recorded', dispatchId }
}
