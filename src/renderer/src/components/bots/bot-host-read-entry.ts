// A bot's entry in a shared host read (bot-host-read-store): its value, listeners and read scheduling.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotReadAsk } from './bot-host-read-asks'
import type { BotSettledWaiter } from './bot-read-settled'

export type BotReadEntry<T> = {
  bot: BotRef
  value: T | null
  /** The last read failed. */
  failure: 'failed' | null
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
  /** Asks for more attached to the currently in-flight read, drained immediately on final unsubscribe. */
  inFlightMore: Set<(value: T | null) => void>
  /** `requestSettled` asks of this entry object; they never move to a later entry for the same bot. */
  settled: Set<BotSettledWaiter<T>>
}

export function createBotReadEntry<T>(bot: BotRef, value: T | null): BotReadEntry<T> {
  return {
    bot,
    value,
    failure: null,
    listeners: new Set(),
    latest: 0,
    scheduled: false,
    timer: null,
    inFlight: false,
    landed: false,
    missed: false,
    again: false,
    startedAt: 0,
    parts: null,
    more: [],
    inFlightMore: new Set(),
    settled: new Set()
  }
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

/** Bounded closed-surface value cache: active entries never consume its slots, and overflow retains compact summaries. */
export function createBotHostKeptValues<T>(
  keepLast: boolean | number,
  compactForKeep?: (value: T) => T,
  compactKeepLimit = 64
) {
  const full = new Map<string, T>()
  const compact = new Map<string, T>()
  const bound = typeof keepLast === 'number' ? keepLast : Infinity
  return {
    take: (key: string): T | null => {
      const kept = full.get(key) ?? compact.get(key) ?? null
      full.delete(key)
      compact.delete(key)
      return kept
    },
    *values(): IterableIterator<T> {
      yield* full.values()
      yield* compact.values()
    },
    peek: (key: string): T | undefined => full.get(key) ?? compact.get(key),
    has: (key: string): boolean => full.has(key) || compact.has(key),
    keepClosed: (key: string, value: T | null): void => {
      if (!keepLast || value === null) {
        return
      }
      compact.delete(key)
      full.delete(key)
      full.set(key, value)
      if (full.size > bound) {
        const oldestKey = full.keys().next().value
        if (oldestKey !== undefined) {
          const oldestValue = full.get(oldestKey)
          full.delete(oldestKey)
          if (compactForKeep && oldestValue !== undefined) {
            compact.delete(oldestKey)
            compact.set(oldestKey, compactForKeep(oldestValue))
            if (compact.size > compactKeepLimit) {
              const oldestCompact = compact.keys().next().value
              if (oldestCompact !== undefined) {
                compact.delete(oldestCompact)
              }
            }
          }
        }
      }
    }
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
