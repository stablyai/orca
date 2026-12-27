import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import type { QueuedAlert, ShardChange, ShardSnapshot } from './shard-state'

// An alert for several phones is queued once per phone. Each notification is written once, and the
// queued alerts refer to it by its place in the list.
type StoredAlert = Omit<QueuedAlert, 'notification'> & { notification: number }

class NotificationList {
  readonly list: PushNotification[] = []
  private readonly places = new Map<PushNotification, number>()

  store(alert: QueuedAlert): StoredAlert {
    let place = this.places.get(alert.notification)
    if (place === undefined) {
      place = this.list.push(alert.notification) - 1
      this.places.set(alert.notification, place)
    }
    return { ...alert, notification: place }
  }
}

const restoreAlert = (alert: StoredAlert, list: PushNotification[]): QueuedAlert => ({
  ...alert,
  notification: list[alert.notification]!
})

type StoredChange = Exclude<ShardChange, { t: 'queue' }> | { t: 'queue'; alert: StoredAlert }

function encodeRow(changes: ShardChange[]): string {
  const notifications = new NotificationList()
  const stored = changes.map((change): StoredChange =>
    change.t === 'queue' ? { t: 'queue', alert: notifications.store(change.alert) } : change
  )
  return JSON.stringify({ notifications: notifications.list, changes: stored })
}

// One send makes at most about 100 KB of changes, so this keeps every row far below the 8 MB limit
// however much arrives in one commit.
export const CHANGES_PER_ROW = 500

export function encodeChanges(changes: ShardChange[]): string[] {
  const rows: string[] = []
  for (let from = 0; from < changes.length; from += CHANGES_PER_ROW) {
    rows.push(encodeRow(changes.slice(from, from + CHANGES_PER_ROW)))
  }
  return rows
}

export function decodeChanges(body: string): ShardChange[] {
  const { notifications, changes } = JSON.parse(body) as {
    notifications: PushNotification[]
    changes: StoredChange[]
  }
  return changes.map((change) =>
    change.t === 'queue' ? { t: 'queue', alert: restoreAlert(change.alert, notifications) } : change
  )
}

export function encodeSnapshot(snapshot: ShardSnapshot): string {
  const notifications = new NotificationList()
  const queue = snapshot.queue.map((alert) => notifications.store(alert))
  return JSON.stringify({ ...snapshot, queue, notifications: notifications.list })
}

export function decodeSnapshot(body: string): ShardSnapshot {
  const { notifications, queue, ...rest } = JSON.parse(body) as Omit<ShardSnapshot, 'queue'> & {
    notifications: PushNotification[]
    queue: StoredAlert[]
  }
  return { ...rest, queue: queue.map((alert) => restoreAlert(alert, notifications)) }
}

// Parts of a long text, never cutting a character in two: half of one cannot be stored.
export function splitText(text: string, maxChars: number): string[] {
  const parts: string[] = []
  for (let from = 0; from < text.length;) {
    let to = Math.min(from + maxChars, text.length)
    if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1]!)) {
      to--
    }
    parts.push(text.slice(from, to))
    from = to
  }
  return parts
}
