// One read of this computer's owner inbox for a store: one read at a time, asks during it joined into one more
// after it, re-read on the inbox's change notices. A read's answer belongs to the subscription it started in.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ownBotHost } from '@/lib/bot-hosts'
import { onOwnerInboxChanged } from '@/lib/owner-inbox-changed-window-event'

/** How long a failed read waits before trying again. */
const RETRY_AFTER_MS = 10_000

export type OwnerInboxRead<T> = {
  /** The last answer; null until one lands. A failed refresh keeps it. */
  value: () => T | null
  /** Whether an answer has landed. */
  loaded: () => boolean
  /** Whether the latest read failed. Before any answer has landed, nothing is known, which is not an empty inbox. */
  failed: () => boolean
  /** Changes what the read holds, ahead of the next read; nothing before an answer has landed. */
  amend: (change: (held: T) => T) => void
  /** Reads again now, as after a failure. */
  retry: () => void
  start: () => void
  stop: () => void
}

export function createOwnerInboxRead<T>(options: {
  method: 'inbox.owner.counts' | 'inbox.owner.list'
  params: () => unknown
  /** Told whenever what the read holds changes. */
  onChange: () => void
}): OwnerInboxRead<T> {
  let value: T | null = null
  let loaded = false
  let failed = false
  let reading = false
  let again = false
  let lifetime = 0
  let stopNotices: (() => void) | null = null
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  function read(): void {
    clearTimeout(retryTimer)
    if (reading) {
      again = true
      return
    }
    reading = true
    again = false
    const mine = lifetime
    void callRuntimeRpc<T>(ownBotHost().target, options.method, options.params(), {
      background: true
    })
      .then((answer) => {
        // A notice during the read means this answer may predate a change already made.
        if (mine === lifetime && (!again || value === null)) {
          value = answer
          failed = false
        }
      })
      .catch((error) => {
        if (mine === lifetime) {
          console.warn('Failed to read the owner inbox:', error)
          failed = true
        }
      })
      .finally(() => {
        if (mine !== lifetime) {
          return
        }
        reading = false
        // With a read queued, only a first answer shows; a failure waits for the queued read to settle.
        if (!again || (!loaded && value !== null)) {
          loaded = value !== null
          options.onChange()
        }
        if (again) {
          read()
        } else if (failed) {
          retryTimer = setTimeout(read, RETRY_AFTER_MS)
        }
      })
  }

  return {
    value: () => value,
    loaded: () => loaded,
    failed: () => failed,
    amend: (change) => {
      if (value !== null) {
        value = change(value)
      }
    },
    retry: read,
    start: () => {
      stopNotices = onOwnerInboxChanged(read)
      read()
    },
    stop: () => {
      stopNotices?.()
      stopNotices = null
      clearTimeout(retryTimer)
      // A read still out belongs to the subscription that started it and settles unheard.
      lifetime += 1
      reading = false
      again = false
      value = null
      loaded = false
      failed = false
    }
  }
}
