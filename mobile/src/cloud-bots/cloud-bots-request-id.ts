import { randomV4Uuid } from '../platform/random-v4-uuid'

// One idempotency key per thing the person sends. A send that failed may still have landed (the
// answer was lost), so retrying the same text reuses its key and the server replays the first
// answer instead of posting twice. Changing the text, or a confirmed send, starts a new key.

export type RetryableRequestIds = {
  /** The key for sending `payload` now. */
  idFor(payload: string): string
  /** The send was answered: the next one gets a new key. */
  settled(): void
}

export function retryableRequestIds(newId: () => string = randomV4Uuid): RetryableRequestIds {
  let pending: { payload: string; id: string } | null = null
  return {
    idFor(payload) {
      if (pending?.payload !== payload) {
        pending = { payload, id: newId() }
      }
      return pending.id
    },
    settled() {
      pending = null
    }
  }
}
