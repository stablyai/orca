import { Notification } from 'electron'
import {
  getEffectiveNotificationSoundId,
  type NotificationDispatchRequest,
  type NotificationDispatchResult,
  type NotificationSettings
} from '../../../shared/notifications/notification-settings-types'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'
import type { buildNotificationOptions } from './notification-options'
import { macosNotificationIdentity } from './macos-notification-center'
import {
  activeNotificationsById,
  logNativeNotificationFailure,
  retainNotificationUntilRelease,
  trackNotificationDisplay
} from './native-notification-lifecycle'
import { recordNotificationDeliveryOutcome } from './notification-permission-probe'
import {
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
  runtime?: NotificationWorkspaceRuntime,
  shouldShow?: () => boolean
): NotificationDispatchResult | Promise<NotificationDispatchResult> {
  if (getEffectiveNotificationSoundId(settings) !== 'system') {
    notificationOptions.silent = true
  }
  const notification = new Notification({
    ...notificationOptions,
    ...macosNotificationIdentity(args)
  })
  const { notificationId, source } = args
  if (notificationId) {
    const previous = activeNotificationsById.get(notificationId)
    if (previous) {
      closeDesktopNotification(previous.notification)
      previous.release()
    }
  }

  // Retain the notification and click handler through display lifetime.
  let clickHandler: (() => void) | null = null
  let failedHandler: ((_event: unknown, error?: string) => void) | null = null
  const displayConfirmation = args.requireDisplayConfirmation
    ? trackNotificationDisplay(notification)
    : undefined
  const entryForId: { notification: Notification; release: () => void } | null = notificationId
    ? { notification, release: () => {} }
    : null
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
    if (notificationId && activeNotificationsById.get(notificationId) === entryForId) {
      activeNotificationsById.delete(notificationId)
    }
  })
  if (entryForId && notificationId) {
    entryForId.release = release
    activeNotificationsById.set(notificationId, entryForId)
  }

  failedHandler = (_event, error) => {
    // Release immediately on macOS delivery/signing failure instead of holding a history slot.
    logNativeNotificationFailure(source, error)
    // Feed permission-card fallback evidence.
    recordNotificationDeliveryOutcome('failed')
    release()
  }
  notification.on('failed', failedHandler)

  const sharedNotificationShareId = shareIdOfSharedHostId(
    args.workspaceExecutionHostId ?? args.executionHost
  )
  // Main-raised notifications for a shared agent may carry raw folder:<id>; route clicks to the share row.
  const worktreeId =
    args.worktreeId && sharedNotificationShareId
      ? scopeSharedFolderWorkspaceKey(sharedNotificationShareId, args.worktreeId)
      : args.worktreeId
  const workspaceIdentity = resolveNotificationWorkspace(args, runtime)
  const clickRoute = resolveNotificationClickRoute(
    worktreeId,
    args.paneKey,
    args.surface === 'agent-session'
  )
  if (clickRoute && workspaceIdentity) {
    clickHandler = () => {
      release()
      void openNotificationClickRoute(clickRoute, workspaceIdentity)
    }
    notification.on('click', clickHandler)
  }

  let suppressedByGate = false
  const submitted = showDesktopNotification(
    notification,
    displayConfirmation?.start,
    shouldShow
      ? () => {
          const allowed = shouldShow()
          if (!allowed) {
            suppressedByGate = true
          }
          return allowed
        }
      : undefined
  )

  if (displayConfirmation) {
    if (submitted === false && suppressedByGate) {
      release()
      return { delivered: false, reason: 'host-muted' }
    }
    if (submitted instanceof Promise) {
      return Promise.race([
        submitted.then((shown) => {
          if (!shown) {
            release()
            return {
              delivered: false,
              reason: suppressedByGate ? 'host-muted' : 'not-displayed'
            } as const
          }
          return null
        }),
        displayConfirmation.result.then((displayed) => {
          if (!displayed) {
            release()
            return { delivered: false, reason: 'not-displayed' } as const
          }
          recordNotificationDeliveryOutcome('delivered')
          return { delivered: true } as const
        })
      ]).then((first) =>
        first !== null
          ? first
          : displayConfirmation.result.then((displayed) => {
              if (!displayed) {
                release()
                return { delivered: false, reason: 'not-displayed' }
              }
              recordNotificationDeliveryOutcome('delivered')
              return { delivered: true }
            })
      )
    }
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
    return submitted.then((shown) => {
      if (shown) {
        return { delivered: true }
      }
      if (suppressedByGate) {
        release()
        return { delivered: false, reason: 'host-muted' }
      }
      return { delivered: false, reason: 'not-displayed' }
    })
  }
  if (!submitted && suppressedByGate) {
    release()
    return { delivered: false, reason: 'host-muted' }
  }
  return { delivered: true }
}
