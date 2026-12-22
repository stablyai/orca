import { Notification, type NotificationConstructorOptions } from 'electron'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import type { AnnouncedNotification } from '../../notifications/announced-notification-registry'

function paneGroupId(paneKey: string): string {
  return `pane:${paneKey}`
}

export function macosPaneNotificationGroup(
  paneKey: string
): Pick<NotificationConstructorOptions, 'groupId'> {
  return process.platform === 'darwin' ? { groupId: paneGroupId(paneKey) } : {}
}

export function macosNotificationIdentity(
  request: NotificationDispatchRequest
): Pick<NotificationConstructorOptions, 'id' | 'groupId'> {
  // Windows toast Tag/Group has different replacement rules.
  if (process.platform !== 'darwin') {
    return {}
  }
  // Structured alerts retire only on reads covering their journal position; keep once-only IDs.
  if (request.structuredOrigin || !request.paneKey) {
    return request.notificationId ? { id: request.notificationId } : {}
  }
  // Reused IDs bind clicks to the first shown Electron object, even after release.
  return macosPaneNotificationGroup(request.paneKey)
}

// Remove without a live object; close cannot work after eviction or restart.
export function removeReadMacosNotifications(
  paneKey: string,
  retired: readonly AnnouncedNotification[],
  removeGroup = true
): void {
  if (process.platform !== 'darwin') {
    return
  }
  if (removeGroup) {
    Notification.removeGroup(paneGroupId(paneKey))
  }
  const ids = retired
    .filter((entry) => entry.origin || entry.paneKey?.startsWith('worktree:'))
    .map((entry) => entry.id)
  if (ids.length > 0) {
    Notification.remove(ids)
  }
}
