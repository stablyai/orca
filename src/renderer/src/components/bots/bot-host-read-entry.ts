// A bot's entry in a shared host read (bot-host-read-store): its value, listeners and read scheduling,
// the last values it keeps, and what a failed read leaves behind.
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotReadAsk } from './bot-host-read-asks'
import type { BotSettledWaiter } from './bot-read-settled'

export type BotReadEntry<T> = {
  bot: BotRef
  value: T | null
  /** The last read failed. */
  failure: 'failed' | null
  /** The latest whole read's error, null once a read lands. */
  error: unknown
  listeners: Set<() => void>
  /** Only the latest read lands, so an older one finishing late cannot overwrite it. */
  latest: number
  /** A read is queued (next microtask, or after the minimum gap). */
  scheduled: boolean
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
  /** A read landed since a surface opened the entry: what it shows is no longer only the kept value. */
  landed: boolean
  /** A notice came while the window was hidden: the value is behind until the read it defers starts. */
  missed: boolean
  /** Asked again while a read ran: one more read follows it. */
  again: boolean
  startedAt: number
  /** What the asks since the last read began cover: some parts, or the whole. */
  parts: BotReadAsk
  /** Asks for more (`requestMore`) waiting on the next read, each told the value it lands. */
  more: ((value: T | null) => void)[]
  /** `requestSettled` asks of this entry object; they never move to a later entry for the same bot. */
  settled: Set<BotSettledWaiter<T>>
}

/** Behind or about to change: a read is scheduled or running, or one a hidden window deferred is owed. */
export function isBotReadPending<T>(entry: BotReadEntry<T> | undefined): boolean {
  return Boolean(entry && (entry.inFlight || entry.scheduled || entry.missed))
}

/** Runs `change`, telling `listeners` (a read's pending watchers, not its value's) when it flipped pending. */
export function tellBotReadPending<T>(
  entry: BotReadEntry<T>,
  listeners: ReadonlySet<() => void>,
  change: () => void
): void {
  const before = isBotReadPending(entry)
  change()
  if (isBotReadPending(entry) !== before) {
    listeners.forEach((listener) => listener())
  }
}

/** A read store's `pending`, `subscribePending` and `noteMissed` over its entries. */
export function botReadPendingApi<T>(
  entries: ReadonlyMap<string, BotReadEntry<T>>,
  pendingListeners: Set<() => void>
) {
  return {
    pending: (key: string): boolean => isBotReadPending(entries.get(key)),
    subscribePending: (listener: () => void): (() => void) => {
      pendingListeners.add(listener)
      return () => pendingListeners.delete(listener)
    },
    noteMissed: (bot: BotRef): void => {
      const entry = entries.get(botRefKey(bot))
      if (entry) {
        tellBotReadPending(entry, pendingListeners, () => (entry.missed = true))
      }
    }
  }
}

/** Keeps `value` as the bot's newest; past a numeric bound the least recently read is dropped, so
 *  the map stays small however many bots a session opens or deletes. */
export function keepLastValue<T>(
  lastValues: Map<string, T>,
  key: string,
  value: T | null,
  keepLast: boolean | number
): void {
  if (!keepLast || !value) {
    return
  }
  lastValues.delete(key)
  lastValues.set(key, value)
  const bound = typeof keepLast === 'number' ? keepLast : Infinity
  const oldest = lastValues.size > bound ? lastValues.keys().next().value : undefined
  if (oldest !== undefined) {
    lastValues.delete(oldest)
  }
}

/** Records a failed whole read's error on its entry; true when it did. An older host lacks the method
 *  on every change notice, so its surface falls back quietly; one that answered before and now lacks
 *  it (the host went back to an older Orca) drops that answer, so nothing keeps acting on what it no
 *  longer has. Other failures keep the last value. */
export function noteReadError(
  error: unknown,
  failure: string,
  entry: { error: unknown; value: unknown },
  record: boolean,
  forget: () => void
): boolean {
  const unsupported = hasRuntimeRpcErrorCode(error, 'method_not_found')
  if (!unsupported) {
    console.error(failure, error)
  }
  if (!record) {
    return false
  }
  entry.error = error
  if (unsupported) {
    entry.value = null
    forget()
  }
  return true
}
