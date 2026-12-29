import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { savedNotification } from './saved-alert'
import type { SavedIds } from './saved-ids'
import type { QueuedAlert, ShardChange, ShardSnapshot } from './shard-state'

// An alert for several phones is queued once per phone. Each notification is written once, and the
// queued alerts refer to it by its place in the list.
type StoredAlert = Omit<QueuedAlert, 'notification' | 'general' | 'collapseId'> & {
  notification: number
  maskedId?: string
  // Rows from before IDs were masked. No alert outlives 5 minutes, so this can go after one release.
  collapseId?: string
}

class NotificationList {
  readonly list: PushNotification[] = []
  private readonly places = new Map<PushNotification, number>()

  constructor(private readonly ids: SavedIds) {}

  store({ general: _general, collapseId, ...alert }: QueuedAlert): StoredAlert {
    let place = this.places.get(alert.notification)
    if (place === undefined) {
      place = this.list.push(savedNotification(alert.notification)) - 1
      this.places.set(alert.notification, place)
    }
    return { ...alert, notification: place, maskedId: this.ids.mask(collapseId, alert.id) }
  }
}

const restoreAlert = (
  { maskedId, collapseId = '', ...alert }: StoredAlert,
  list: PushNotification[],
  ids: SavedIds
): QueuedAlert => ({
  ...alert,
  collapseId: maskedId === undefined ? collapseId : ids.unmask(maskedId, alert.id),
  notification: list[alert.notification]!,
  general: true
})

type StoredChange = Exclude<ShardChange, { t: 'queue' }> | { t: 'queue'; alert: StoredAlert }

function encodeRow(changes: ShardChange[], ids: SavedIds): string {
  const notifications = new NotificationList(ids)
  const stored = changes.map((change): StoredChange =>
    change.t === 'queue' ? { t: 'queue', alert: notifications.store(change.alert) } : change
  )
  return JSON.stringify({ notifications: notifications.list, changes: stored })
}

// One send makes at most about 100 KB of changes, so this keeps every row far below the 8 MB limit
// however much arrives in one commit.
export const CHANGES_PER_ROW = 500

export function encodeChanges(changes: ShardChange[], ids: SavedIds): string[] {
  const rows: string[] = []
  for (let from = 0; from < changes.length; from += CHANGES_PER_ROW) {
    rows.push(encodeRow(changes.slice(from, from + CHANGES_PER_ROW), ids))
  }
  return rows
}

export function decodeChanges(body: string, ids: SavedIds): ShardChange[] {
  const { notifications, changes } = JSON.parse(body) as {
    notifications: PushNotification[]
    changes: StoredChange[]
  }
  return changes.map((change) =>
    change.t === 'queue'
      ? { t: 'queue', alert: restoreAlert(change.alert, notifications, ids) }
      : change
  )
}

export function encodeSnapshot(snapshot: ShardSnapshot, ids: SavedIds): string {
  const notifications = new NotificationList(ids)
  const queue = snapshot.queue.map((alert) => notifications.store(alert))
  return JSON.stringify({ ...snapshot, queue, notifications: notifications.list })
}

export function decodeSnapshot(body: string, ids: SavedIds): ShardSnapshot {
  const { notifications, queue, ...rest } = JSON.parse(body) as Omit<ShardSnapshot, 'queue'> & {
    notifications: PushNotification[]
    queue: StoredAlert[]
  }
  return { ...rest, queue: queue.map((alert) => restoreAlert(alert, notifications, ids)) }
}
