import type { WebContents } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { notificationDeliveryId } from '../../../shared/notifications/notification-delivery-id'
import type * as n from '../../../shared/notifications/notification-settings-types'
import type { AnnouncedNotificationRegistry } from '../../notifications/announced-notification-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { scopeNotificationRequestToOwner } from './notification-owner-routing'

const deny = (reason: n.NotificationDispatchResult['reason']) => ({ delivered: false, reason })
export const createTerminalLimitGateState = () => ({
  claimedPaired: new Set<string>(),
  readWaiters: new Set<(s: string) => void>()
})
type GateState = ReturnType<typeof createTerminalLimitGateState>
export const noteLocalAttentionRead = (
  state: GateState,
  ack: n.NotificationAttentionAcknowledgement,
  host?: n.NotificationDispatchRequest['executionHost']
) => {
  const { worktree: wt } = ack
  if (!host && wt && (!wt.executionHostId || wt.executionHostId === LOCAL_EXECUTION_HOST_ID)) {
    state.readWaiters.forEach((fn) => fn(wt.workspaceId))
  }
}
/** Gate local terminal usage-limit failures on the host verdict and dedupe concurrent paired windows. */
export async function dispatchWithLimitGate(
  sender: Pick<WebContents, 'id' | 'isDestroyed'>,
  request: n.NotificationDispatchRequest,
  runtime: OrcaRuntimeService | undefined,
  announced: Pick<AnnouncedNotificationRegistry, 'wasRead' | 'hasAnnouncement'>,
  state: GateState,
  dispatch: (req: n.NotificationDispatchRequest) => Promise<n.NotificationDispatchResult>
): Promise<n.NotificationDispatchResult> {
  let req = scopeNotificationRequestToOwner(sender, request, runtime)
  if (req.source !== 'agent-task-complete' || req.agentTurnOutcome !== 'failure') {
    return dispatch(req)
  }
  const handle =
    req.surface !== 'agent-session' &&
    !req.executionHost &&
    req.agentState === 'done' &&
    req.paneKey &&
    (req.agentStateStartedAt !== undefined || req.agentTurnEndedAt !== undefined)
      ? runtime?.lookupTerminalLimitVerdict?.({
          executionHostId: req.workspaceExecutionHostId,
          worktreeId: req.worktreeId,
          paneKey: req.paneKey,
          ptyId: req.agentPtyId,
          stateStartedAt: req.agentStateStartedAt,
          turnEndedAt: req.agentTurnEndedAt
        })
      : null
  if (handle) {
    let read = false
    const onRead = (s: string) => (read ||= s === req.paneKey || s === req.worktreeId)
    state.readWaiters.add(onRead)
    const v = await handle.awaitVerdict().finally(() => state.readWaiters.delete(onRead))
    if (v.disposition === 'suppressed' || sender.isDestroyed()) {
      return deny('suppressed-switch')
    }
    req = scopeNotificationRequestToOwner(sender, req, runtime)
    const blocked =
      req.worktreeId && runtime?.isWorkspaceNotificationMuted?.(req.worktreeId)
        ? 'host-muted'
        : read || announced.wasRead(req)
          ? 'already-read'
          : !handle.claimAlertDelivery()
            ? 'suppressed-switch'
            : null
    const extra = {
      agentFailure: req.agentFailure ?? v.failure,
      agentFailureReason: req.agentFailureReason ?? v.reasonText
    }
    return blocked ? deny(blocked) : dispatch({ ...req, ...extra })
  }
  if (req.localLimitSwitchMatched) {
    return deny('suppressed-switch')
  }
  if (req.executionHost && req.notificationId && req.agentStateStartedAt !== undefined) {
    const id = notificationDeliveryId(req.notificationId, req.executionHost)
    if (announced.hasAnnouncement({ notificationId: id }) || state.claimedPaired.has(id)) {
      return deny('suppressed-switch')
    }
    if (state.claimedPaired.size >= 64) {
      state.claimedPaired.delete(state.claimedPaired.values().next().value!)
    }
    state.claimedPaired.add(id)
    const res = await dispatch(req)
    if (res.reason === 'cooldown') {
      state.claimedPaired.delete(id)
    }
    return res
  }
  return dispatch(req)
}
