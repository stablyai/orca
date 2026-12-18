import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import type { MobilePushFilter } from '../../../../src/shared/notifications/mobile-push-contract'

const KEY = 'orca:notificationDeliveryPreferences'
export type NotificationDeliveryPreferences = {
  onlyWhenDesktopAway: boolean
  onlyWhenAgentNeedsInput: boolean
  sound: boolean
  suppressWhileViewing: boolean
  // Skip host push registration; alerts arrive only over the live connection to the host.
  localOnly: boolean
}

export const DEFAULT_NOTIFICATION_DELIVERY: NotificationDeliveryPreferences = {
  onlyWhenDesktopAway: true,
  onlyWhenAgentNeedsInput: false,
  sound: true,
  suppressWhileViewing: true,
  localOnly: false
}

// Throws when saved preferences cannot be read, so consent checks can tell that apart from none saved.
export async function readNotificationDeliveryPreferences(): Promise<NotificationDeliveryPreferences> {
  const raw = await AsyncStorage.getItem(KEY)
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

export async function loadNotificationDeliveryPreferences(): Promise<NotificationDeliveryPreferences> {
  return readNotificationDeliveryPreferences().catch(() => ({ ...DEFAULT_NOTIFICATION_DELIVERY }))
}

export async function saveNotificationDeliveryPreferences(
  value: NotificationDeliveryPreferences
): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(value))
}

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
