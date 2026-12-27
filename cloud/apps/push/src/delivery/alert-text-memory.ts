import { randomUUID } from 'node:crypto'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'

// How long the other instances leave a row that can be sent to the one holding its text.
export const TEXT_HOLDER_FIRST_MS = 5_000
// About 10 MB. Over it, an alert goes out with the general text.
const MAX_HELD_TEXTS = 20_000

type HeldText = Pick<PushNotification, 'title' | 'body'> & { expiresAt: number }

// What an alert says stays in the memory of the instance that accepted it and never reaches the
// database. An instance that does not hold it sends the general text.
export class AlertTextMemory {
  // Marks a waiting row in lease_token, so that other instances leave it to this one at first.
  readonly holder = `text:${randomUUID()}`
  private readonly texts = new Map<string, HeldText>()

  constructor(private readonly capacity = MAX_HELD_TEXTS) {}

  hold(id: string, notification: PushNotification, expiresAt: number): string | null {
    const full = this.texts.size >= this.capacity && !this.texts.has(id)
    if (notification.kind === 'dismiss' || full) {
      return null
    }
    this.texts.set(id, { title: notification.title, body: notification.body, expiresAt })
    return this.holder
  }

  restore<T extends PushNotification>(id: string, notification: T): T {
    const held = this.texts.get(id)
    return held ? { ...notification, title: held.title, body: held.body } : notification
  }

  forget(id: string): void {
    this.texts.delete(id)
  }

  holdsAny(now: number): boolean {
    for (const [id, { expiresAt }] of this.texts) {
      if (expiresAt <= now) {
        this.texts.delete(id)
      }
    }
    return this.texts.size > 0
  }
}

// The title goes too: for a workspace without a name it can be the terminal's, which quotes the chat.
export function withoutText<T extends PushNotification>(notification: T): T {
  return {
    ...notification,
    title: 'Orca',
    body:
      notification.agentState === 'finished'
        ? 'New reply. Open Orca to view.'
        : 'Open Orca to view.'
  }
}
