import type { MobileNotificationEvent } from '#shared/notifications/mobile-notification-events'

export function createNotificationStreamFilter(includeDesktopSuppressed = false) {
  return (event: MobileNotificationEvent): boolean =>
    includeDesktopSuppressed ||
    event.type !== 'notification' ||
    (event.desktopAllowed !== false && event.legacySocketAllowed !== false)
}
