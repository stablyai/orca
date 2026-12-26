import { Platform } from 'react-native'
import type { MobilePushFilter } from '../../../../src/shared/notifications/mobile-push-contract'
import { createStoredSetting } from '../../storage/create-stored-setting'

export type NotificationDeliveryPreferences = {
  onlyWhenDesktopAway: boolean
  onlyWhenAgentNeedsInput: boolean
  sound: boolean
  suppressWhileViewing: boolean
}

export const DEFAULT_NOTIFICATION_DELIVERY: NotificationDeliveryPreferences = {
  onlyWhenDesktopAway: true,
  onlyWhenAgentNeedsInput: false,
  sound: true,
  suppressWhileViewing: true
}

function decodeNotificationDelivery(raw: string | null): NotificationDeliveryPreferences {
  if (!raw) {
    return { ...DEFAULT_NOTIFICATION_DELIVERY }
  }
  const stored = JSON.parse(raw) as Record<string, unknown>
  const result = { ...DEFAULT_NOTIFICATION_DELIVERY }
  for (const key of Object.keys(result) as (keyof NotificationDeliveryPreferences)[]) {
    if (typeof stored?.[key] === 'boolean') {
      result[key] = stored[key]
    }
  }
  return result
}

export const {
  load: loadNotificationDeliveryPreferences,
  save: saveNotificationDeliveryPreferences
} = createStoredSetting<NotificationDeliveryPreferences>({
  key: 'orca:notificationDeliveryPreferences',
  decode: decodeNotificationDelivery,
  encode: JSON.stringify
})

export function notificationPreferencesFilter(
  value: NotificationDeliveryPreferences
): MobilePushFilter {
  const ios = Platform.OS === 'ios'
  return {
    onlyWhenDesktopAway: value.onlyWhenDesktopAway,
    onlyWhenAgentNeedsInput: value.onlyWhenAgentNeedsInput,
    sound: value.sound,
    // Only iOS shows a count on the icon; an older app never lowered or cleared one, so it never asks.
    badge: ios,
    ...(ios ? { clearBadgeOnOpen: true } : {})
  }
}
