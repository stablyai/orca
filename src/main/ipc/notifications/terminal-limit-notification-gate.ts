import type { WebContents } from 'electron'
import { notificationDeliveryId } from '../../../shared/notifications/notification-delivery-id'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult
} from '../../../shared/notifications/notification-settings-types'
import type { AnnouncedNotificationRegistry } from '../../notifications/announced-notification-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { scopeNotificationRequestToOwner } from './notification-owner-routing'

const deny = (reason: NotificationDispatchResult['reason']) => ({
  proceed: false as const,
  result: { delivered: false, reason }
})
export const createTerminalLimitGateState = () => ({
  claimedPaired: new Set<string>(),
  readWaiters: new Set<(s: string) => void>()
})

/** Gate local terminal usage-limit failures on the host verdict and dedupe concurrent paired windows. */
export async function gateTerminalLimitNotification(
  sender: Pick<WebContents, 'id' | 'isDestroyed'>,
  request: NotificationDispatchRequest,
  runtime: OrcaRuntimeService | undefined,
  announced: Pick<AnnouncedNotificationRegistry, 'wasRead' | 'hasAnnouncement'>,
  state: ReturnType<typeof createTerminalLimitGateState>
) {
  let req = scopeNotificationRequestToOwner(sender, request, runtime)
  if (req.source !== 'agent-task-complete' || req.agentTurnOutcome !== 'failure') {
    return { proceed: true as const, request: req }
  }
  const hasStamp = req.agentStateStartedAt !== undefined || req.agentTurnEndedAt !== undefined
  const handle =
    req.surface !== 'agent-session' &&
    !req.executionHost &&
    req.agentState === 'done' &&
    req.paneKey &&
    hasStamp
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
    if (req.worktreeId && runtime?.isWorkspaceNotificationMuted?.(req.worktreeId)) {
      return deny('host-muted')
    }
    if (read || announced.wasRead(req)) {
      return deny('already-read')
    }
    if (!handle.claimAlertDelivery()) {
      return deny('suppressed-switch')
    }
    return {
      proceed: true as const,
      request: {
        ...req,
        agentFailure: req.agentFailure ?? v.failure,
        agentFailureReason: req.agentFailureReason ?? v.reasonText
      }
    }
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
  }
  return { proceed: true as const, request: req }
}
