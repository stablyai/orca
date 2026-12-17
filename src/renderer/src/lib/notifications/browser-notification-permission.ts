const PERMISSION_PROMPTED_STORAGE_KEY = 'orca.web.notifications.permission-prompted.v1'

export const BROWSER_NOTIFICATION_PERMISSION_CHANGED_EVENT =
  'orca:web-notification-permission-changed'

let permissionPromptedInMemory = false

export function isBrowserNotificationSupported(): boolean {
  return (
    typeof Notification !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext === true
  )
}

export function readBrowserNotificationPermission(): NotificationPermission {
  return typeof Notification === 'undefined' ? 'default' : Notification.permission
}

export function wasBrowserNotificationPermissionRequested(): boolean {
  if (permissionPromptedInMemory) {
    return true
  }
  try {
    return window.localStorage.getItem(PERMISSION_PROMPTED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function markBrowserNotificationPermissionRequested(): void {
  permissionPromptedInMemory = true
  try {
    window.localStorage.setItem(PERMISSION_PROMPTED_STORAGE_KEY, '1')
  } catch {
    // Why: private-mode storage failure must not stop the permission prompt.
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') {
    return 'default'
  }
  markBrowserNotificationPermissionRequested()
  try {
    const result = await Notification.requestPermission()
    return result ?? Notification.permission
  } catch {
    return Notification.permission
  } finally {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(BROWSER_NOTIFICATION_PERMISSION_CHANGED_EVENT))
    }
  }
}
