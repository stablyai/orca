import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import type { AlertIdKey } from './alert-id-key.js'
import { parsePushDeliveryPayload, savedCollapseId } from './push-delivery-payload.js'

export async function reconcileQueuedDismissal(
  tx: PushDatabase,
  dismissal: {
    host: string
    registrationId: string
    notification: PushNotification
    now: number
    ids: AlertIdKey
  },
  collapseId: string
): Promise<void> {
  const { host, registrationId, notification, now, ids } = dismissal
  await tx.query(
    `INSERT INTO push_dismissed_events(host_fingerprint, notification_epoch, notification_id, notification_seq, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(host_fingerprint, notification_epoch, notification_id)
    DO UPDATE SET notification_seq = CASE WHEN push_dismissed_events.notification_seq > excluded.notification_seq THEN push_dismissed_events.notification_seq ELSE excluded.notification_seq END, created_at = excluded.created_at`,
    [
      host,
      notification.notificationEpoch,
      ids.lookupId(collapseId),
      notification.notificationSeq,
      now
    ]
  )
  const deliveries = await tx.query(
    "SELECT batch_id, payload_json FROM push_delivery_batches WHERE host_fingerprint = ? AND registration_id = ? AND kind = 'alert' AND state = 'pending' AND lease_until <= ?",
    [host, registrationId, now]
  )
  for (const delivery of deliveries) {
    const queued = parsePushDeliveryPayload(String(delivery.payload_json))
    if (
      queued.notificationEpoch !== notification.notificationEpoch ||
      savedCollapseId(queued, host, ids) !== collapseId ||
      queued.notificationSeq > notification.notificationSeq
    ) {
      continue
    }
    // The lease guard re-evaluates after a concurrent claim commits; that alert then goes out and
    // this dismissal is delivered after it.
    await tx.query(
      "DELETE FROM push_delivery_batches WHERE batch_id = ? AND state = 'pending' AND lease_until <= ?",
      [delivery.batch_id, now]
    )
  }
}

export async function isDismissedAlert(
  tx: PushDatabase,
  host: string,
  notification: PushNotification,
  lookupId: string
): Promise<boolean> {
  if (notification.kind === 'dismiss') {
    return false
  }
  const rows = await tx.query(
    'SELECT notification_seq FROM push_dismissed_events WHERE host_fingerprint = ? AND notification_epoch = ? AND notification_id = ?',
    [host, notification.notificationEpoch, lookupId]
  )
  return Number(rows[0]?.notification_seq ?? -1) >= notification.notificationSeq
}
