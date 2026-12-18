import { loadPushNotificationsEnabled } from '../../storage/preferences'
import { loadNotificationDeliveryPreferences } from '../delivery-policy/notification-delivery-preferences'

// Local-only keeps notifications on but registers no host for remote push.
export async function loadRemotePushAllowed(): Promise<boolean> {
  return (
    (await loadPushNotificationsEnabled()) &&
    !(await loadNotificationDeliveryPreferences()).localOnly
  )
}

// Queue unregisters for every registered host, including offline ones, so a later connection retires them.
export function applyRemotePushIntent(
  records: { readonly registered: Set<string>; readonly pending: Set<string> },
  remotePushAllowed: boolean
): void {
  if (remotePushAllowed) {
    records.pending.clear()
    return
  }
  for (const hostId of records.registered) {
    records.pending.add(hostId)
  }
}
