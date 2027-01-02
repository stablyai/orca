import type { ToastDuration } from '#shared/notifications/notification-settings-types'

export function toastDurationMs(duration: ToastDuration | undefined): number | undefined {
  if (!duration || duration === 'default') {
    return undefined
  }
  return duration === 'manual' ? Infinity : Number(duration) * 1000
}
