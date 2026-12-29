import { randomUUID } from 'node:crypto'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'

// How long the other instances leave a row that can be sent to the one holding its text.
export const TEXT_HOLDER_FIRST_MS = 10_000
// Up to 40 MB. Over it, an alert goes out with the general text.
const MAX_HELD_TEXTS = 20_000
const TEXT_HOLDER_PREFIX = 'text:'

// `dueAt` is Infinity while a send is running.
type HeldText = Pick<PushNotification, 'title' | 'body'> & { expiresAt: number; dueAt: number }

// What an alert says stays in the memory of the instance that accepted it and never reaches the
// database. An instance that does not hold it sends the general text.
export class AlertTextMemory {
  // Marks a waiting row in lease_token, so that other instances leave it to this one at first.
  readonly holder = `${TEXT_HOLDER_PREFIX}${randomUUID()}`
  private readonly texts = new Map<string, HeldText>()
  private closed = false

  constructor(private readonly capacity = MAX_HELD_TEXTS) {}

  hold(id: string, notification: PushNotification, expiresAt: number, now: number): string | null {
    const full = this.texts.size >= this.capacity && !this.texts.has(id)
    if (this.closed || full || notification.kind === 'dismiss') {
      return null
    }
    const { title, body } = notification
    this.texts.set(id, { title, body, expiresAt, dueAt: now })
    return this.holder
  }

  // The mark for a row that waits until `dueAt`, if its text is here.
  waitUntil(id: string, dueAt: number): string | null {
    const held = this.texts.get(id)
    if (!held) {
      return null
    }
    held.dueAt = dueAt
    return this.closed ? null : this.holder
  }

  take<T extends PushNotification>(id: string, notification: T): T {
    const held = this.texts.get(id)
    if (!held) {
      return notification
    }
    held.dueAt = Infinity
    return { ...notification, title: held.title, body: held.body }
  }

  forget(id: string): void {
    this.texts.delete(id)
  }

  // Due only while the others leave the row alone: it can be gone without this instance knowing.
  // Polled, so it also drops what has expired.
  hasDue(now: number): boolean {
    let due = false
    for (const [id, { expiresAt, dueAt }] of this.texts) {
      if (expiresAt <= now) {
        this.texts.delete(id)
      } else if (dueAt <= now && now < dueAt + TEXT_HOLDER_FIRST_MS) {
        due = true
      }
    }
    return due
  }

  close(): void {
    this.closed = true
  }
}

// The instance another one's row is left to for now, if any.
export function otherTextHolder(
  row: { lease_until?: unknown; lease_token?: unknown },
  self: string | undefined
): string | null {
  const mark = String(row.lease_token ?? '')
  const waiting = Number(row.lease_until) === 0 && mark.startsWith(TEXT_HOLDER_PREFIX)
  return waiting && mark !== self ? mark : null
}

const GENERAL_BODIES = {
  finished: 'New reply. Open Orca to view.',
  'needs-input': 'An agent needs your attention. Open Orca to view.'
}

// The title goes too: for a workspace without a name it can be the terminal's, which quotes the chat.
export function withoutText<T extends PushNotification>(notification: T): T {
  const { agentState } = notification
  const body = agentState ? GENERAL_BODIES[agentState] : 'New notification. Open Orca to view.'
  return { ...notification, title: 'Orca', body }
}
