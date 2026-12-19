import { loadPushNotificationsEnabled } from '../../storage/preferences'
import { readNotificationDeliveryPreferences } from '../delivery-policy/notification-delivery-preferences'

// Local-only keeps notifications on but registers no host for remote push.
// An unreadable delivery mode throws: reconcile retries later instead of registering.
export async function loadRemotePushAllowed(): Promise<boolean> {
  return (
    (await loadPushNotificationsEnabled()) &&
    !(await readNotificationDeliveryPreferences()).localOnly
  )
}

// Disabling needs no delivery mode; null when enabling with an unreadable one, so reconcile decides later.
export async function loadRemotePushIntent(enabled: boolean): Promise<boolean | null> {
  if (!enabled) {
    return false
  }
  return readNotificationDeliveryPreferences().then(
    (delivery) => !delivery.localOnly,
    () => null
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

const registrationListeners = new Set<() => void>()

/** Registration records changed, e.g. a host was unregistered after local-only turned on. */
export function subscribeRemotePushRegistrations(listener: () => void): () => void {
  registrationListeners.add(listener)
  return () => registrationListeners.delete(listener)
}

export function notifyRemotePushRegistrations(): void {
  for (const listener of registrationListeners) {
    listener()
  }
}
