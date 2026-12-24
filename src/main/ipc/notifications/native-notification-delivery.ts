import { Notification } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { showAgentPopup } from '../../window/windows-agent-popups'
import { isAppSilencedByWindowsFocusAssist } from '../../notifications/windows-focus-state'
import { getWindowsNotificationAppUserModelId } from '../../notifications/windows-notification-app-user-model-id'
import {
  getEffectiveNotificationSoundId,
  usesWindowsAgentPopup,
  type NotificationDispatchRequest,
  type NotificationDispatchResult,
  type NotificationSettings
} from '../../../shared/notifications/notification-settings-types'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { type buildNotificationOptions, normalizeNotificationText } from './notification-options'
import { macosNotificationIdentity } from './macos-notification-center'
import {
  activeNotificationsById,
  trackDesktopNotification,
  logNativeNotificationFailure,
  retainNotificationUntilRelease,
  trackNotificationDisplay
} from './native-notification-lifecycle'
import { recordNotificationDeliveryOutcome } from './notification-permission-probe'
import {
  findNotificationTargetWindow,
  resolveNotificationWorkspace,
  type NotificationWorkspaceRuntime
} from './notification-owner-routing'
import {
  openNotificationClickRoute,
  resolveNotificationClickRoute
} from './notification-click-route'
import {
  cancelPendingDesktopNotification,
  closeDesktopNotification,
  showDesktopNotification
} from '../../notifications/desktop-notification'

export function deliverNativeNotification(
  args: NotificationDispatchRequest,
  notificationOptions: ReturnType<typeof buildNotificationOptions>,
  settings: NotificationSettings,
  runtime?: NotificationWorkspaceRuntime
): NotificationDispatchResult | Promise<NotificationDispatchResult> {
  const { notificationId, source } = args
  const share = shareIdOfSharedHostId(args.workspaceExecutionHostId ?? args.executionHost)
  const worktreeId =
    args.worktreeId && share
      ? scopeSharedFolderWorkspaceKey(share, args.worktreeId)
      : args.worktreeId
  const workspaceIdentity = resolveNotificationWorkspace(args, runtime)
  const clickRoute = resolveNotificationClickRoute(
    worktreeId,
    args.paneKey,
    args.surface === 'agent-session'
  )
  const openTarget =
    clickRoute && workspaceIdentity
      ? () => void openNotificationClickRoute(clickRoute, workspaceIdentity)
      : undefined

  const usePopup = usesWindowsAgentPopup(process.platform, settings, source)
  if (usePopup && isAppSilencedByWindowsFocusAssist(getWindowsNotificationAppUserModelId())) {
    return { delivered: false, reason: 'suppressed-focus' }
  }
  if (notificationId) {
    activeNotificationsById.get(notificationId)?.()
  }
  if (usePopup) {
    const target = findNotificationTargetWindow(args, runtime)
    const needsInput = args.agentState === 'blocked' || args.agentState === 'waiting'
    const failed = args.agentTurnOutcome === 'failure' || args.agentTurnOutcome === 'interruption'
    const completed =
      args.agentState === 'done' && (!args.agentTurnOutcome || args.agentTurnOutcome === 'success')
    return showAgentPopup(
      {
        title: normalizeNotificationText(notificationOptions.title),
        body: normalizeNotificationText(notificationOptions.body),
        label: normalizeNotificationText(args.terminalTitle, 80),
        appLabel: translateMain('statusBar.attention.orca', 'Orca'),
        closeLabel: translateMain('agentCliUpdate.toastClose', 'Close'),
        state: needsInput ? 'input' : failed ? 'failed' : completed ? 'complete' : 'other'
      },
      target?.isMinimized() ? target.getNormalBounds() : target?.getBounds(),
      openTarget,
      (dismiss) => trackDesktopNotification(notificationId, dismiss)
    )
  }
  if (getEffectiveNotificationSoundId(settings) !== 'system') {
    notificationOptions.silent = true
  }
  const notification = new Notification({
    ...notificationOptions,
    ...macosNotificationIdentity(args)
  })

  // Retain the notification and click handler through display lifetime.
  let clickHandler: (() => void) | null = null
  let failedHandler: ((_event: unknown, error?: string) => void) | null = null
  const displayConfirmation = args.requireDisplayConfirmation
    ? trackNotificationDisplay(notification)
    : undefined
  const untrack = trackDesktopNotification(notificationId, () => {
    closeDesktopNotification(notification)
    release()
  })
  const release = retainNotificationUntilRelease(notification, () => {
    cancelPendingDesktopNotification(notification)
    displayConfirmation?.cancel()
    if (clickHandler) {
      notification.removeListener('click', clickHandler)
      clickHandler = null
    }
    if (failedHandler) {
      notification.removeListener('failed', failedHandler)
      failedHandler = null
    }
    untrack()
  })

  failedHandler = (_event, error) => {
    // Release immediately on macOS delivery/signing failure instead of holding a history slot.
    logNativeNotificationFailure(source, error)
    // Feed permission-card fallback evidence.
    recordNotificationDeliveryOutcome('failed')
    release()
  }
  notification.on('failed', failedHandler)

  if (openTarget) {
    clickHandler = () => {
      release()
      openTarget()
    }
    notification.on('click', clickHandler)
  }

  const submitted = showDesktopNotification(notification, displayConfirmation?.start)

  if (displayConfirmation) {
    return displayConfirmation.result.then((displayed) => {
      if (!displayed) {
        release()
        return { delivered: false, reason: 'not-displayed' }
      }
      recordNotificationDeliveryOutcome('delivered')
      return { delivered: true }
    })
  }

  if (submitted instanceof Promise) {
    // Why: a stalled Linux service never receives the banner, so it is not announced.
    return submitted.then((shown) =>
      shown ? { delivered: true } : { delivered: false, reason: 'not-displayed' }
    )
  }
  return { delivered: true }
}
