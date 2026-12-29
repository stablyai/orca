import type { Notification } from 'electron'
import { closeDesktopNotification } from '../../notifications/desktop-notification'

const NOTIFICATION_DISPLAY_CONFIRMATION_TIMEOUT_MS = 2500
const NOTIFICATION_HISTORY_LIMIT = 256
const retainedHistoryNotifications = new Map<Notification, () => void>()

// Keep strong references so GC cannot discard displayed notifications and click handlers.
export const activeNotifications = new Set<Notification>()
export const activeNotificationsById = new Map<string, () => void>()

export function trackDesktopNotification(id: string | undefined, close: () => void): () => void {
  if (id) {
    activeNotificationsById.set(id, close)
  }
  return () => {
    if (id && activeNotificationsById.get(id) === close) {
      activeNotificationsById.delete(id)
    }
  }
}

export function retainNotificationUntilRelease(
  notification: Notification,
  onRelease?: () => void
): () => void {
  activeNotifications.add(notification)
  let released = false

  function release(): void {
    if (released) {
      return
    }
    released = true
    activeNotifications.delete(notification)
    notification.removeListener('close', onClose)
    retainedHistoryNotifications.delete(notification)
    onRelease?.()
  }

  function onClose(details?: Electron.NotificationCloseEventParams): void {
    // Windows hides the banner before the notification leaves Action Center.
    if (process.platform === 'win32' && details?.reason === 'timedOut') {
      return
    }
    release()
  }

  notification.on('close', onClose)
  // Bounded by count, not time: a notification stays clickable in the system's history for hours.
  retainedHistoryNotifications.set(notification, release)
  if (retainedHistoryNotifications.size > NOTIFICATION_HISTORY_LIMIT) {
    const oldest = retainedHistoryNotifications.entries().next().value
    if (oldest) {
      // Remove the toast too, so history never contains a target whose handler we discarded.
      closeDesktopNotification(oldest[0])
      oldest[1]()
    }
  }

  return release
}

export function trackNotificationDisplay(notification: Notification): {
  result: Promise<boolean>
  start: () => void
  cancel: () => void
} {
  const { promise: result, resolve } = Promise.withResolvers<boolean>()
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function settle(displayed: boolean): void {
    if (settled) {
      return
    }
    settled = true
    notification.removeListener('show', onShow)
    notification.removeListener('failed', cancel)
    notification.removeListener('close', cancel)
    clearTimeout(timer)
    resolve(displayed)
  }

  function onShow(): void {
    settle(true)
  }

  function cancel(): void {
    settle(false)
  }

  notification.once('show', onShow)
  notification.once('failed', cancel)
  notification.once('close', cancel)
  return {
    result,
    start: () => {
      if (!settled) {
        timer = setTimeout(cancel, NOTIFICATION_DISPLAY_CONFIRMATION_TIMEOUT_MS)
      }
    },
    cancel
  }
}

export function logNativeNotificationFailure(context: string, error?: string): void {
  console.warn(
    `[notifications] ${context} notification failed to show${error ? `: ${error}` : '.'}`
  )
}
