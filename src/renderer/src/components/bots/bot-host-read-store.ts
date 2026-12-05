// One host read about a bot (its Activity, its chats tree, its Items), shared by every surface showing
// that bot: one read at a time per bot, asks during it shared by one more after it.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { reuseEqualJson } from '../../../../shared/reuse-equal-json'
import type { BotChangeKind, BotChangeScope } from '../../../../shared/bots/bot-change-scope'
import { BotReadMoreFailed } from '../../../../shared/bots/bot-read-more-failed'
import { addBotReadAsk, botReadLoadAsk, type BotHostReadOptions } from './bot-host-read-asks'
import { callBotRpcWithAuthority, type BotReadAuthority } from './bot-read-authority'
import {
  BOT_READ_SETTLE_MS,
  finishBotSettledWaiter,
  qualifyBotSettledWaiters,
  type BotReadSettled,
  type BotSettledWaiter
} from './bot-read-settled'
import {
  botReadPendingApi,
  isBotReadPending,
  keepLastValue,
  noteReadError,
  tellBotReadPending,
  type BotReadEntry
} from './bot-host-read-entry'

export type { BotReadSettled } from './bot-read-settled'

/** One host read about a bot (its Activity, its chats tree), shared by every surface showing that bot. */
export type BotHostRead<T> = {
  /** The kinds of change to the bot that can change this read. */
  kinds: readonly BotChangeKind[]
  /** `parts`: only these changed (`BotHostReadOptions`); absent: read whole. */
  request: (bot: BotRef, parts?: readonly string[] | null) => void
  /** More of the value (its next page), read at once in turn with the rest; the value it lands, or
   *  null when that read failed or the last surface closed. */
  requestMore: (bot: BotRef) => Promise<T | null>
  /** A whole read that starts after this ask and finishes within `BOT_READ_SETTLE_MS` of it; uncertain
   *  when that read fails, the time runs out, or the last surface closes. Needs an open surface. */
  requestSettled: (
    bot: BotRef,
    deadline?: number,
    canStart?: () => boolean
  ) => Promise<BotReadSettled<T>>
  /** The parts a notice can have changed in the bot's value; null: read whole. */
  partsOf: (scope: BotChangeScope | undefined, bot: BotRef) => readonly string[] | null
  subscribe: (bot: BotRef, listener: () => void) => () => void
  snapshot: (key: string) => T | null
  /** Ready once a value landed; until then, loading or why none came. */
  state: (key: string) => BotHostReadState
  /** A value landed, but the latest read of it failed: what's shown is the last good one. */
  refreshFailed: (key: string) => boolean
  /** A read of the bot landed since its surfaces opened it (a kept value alone doesn't count). */
  landed: (key: string) => boolean
  /** A read of the bot is scheduled or in flight. */
  reading: (key: string) => boolean
  /** Reading, or owed a read a hidden window deferred: the value may be behind. */
  pending: (key: string) => boolean
  /** Told whenever some bot's `pending` flips; a value's listeners are not. */
  subscribePending: (listener: () => void) => () => void
  /** A notice the window deferred while hidden; pending until the next read starts. */
  noteMissed: (bot: BotRef) => void
  /** The latest whole read's error (an older host's method_not_found, say); null once one lands. */
  errorSnapshot: (key: string) => unknown
}

export type BotHostReadState = 'loading' | 'ready' | 'failed'

export function createBotHostRead<T>(
  method: string,
  /** The default read's value, from its reply and the host incarnation it was sent to. */
  pick: (result: never, authority: BotReadAuthority) => T,
  failure: string,
  kinds: readonly BotChangeKind[],
  /** The least time between two reads' starts; asks in between share the one after it. */
  minIntervalMs = 0,
  /** Keep each bot's last value after its last surface closes, shown at once when one opens again while it re-reads.
   *  A number keeps only that many bots', the least recently read dropped first. */
  keepLast: boolean | number = false,
  options?: BotHostReadOptions<T>
): BotHostRead<T> {
  const entries = new Map<string, BotReadEntry<T>>()
  const pendingListeners = new Set<() => void>()
  const readDefault = (bot: BotRef): Promise<{ result: never; authority: BotReadAuthority }> =>
    callBotRpcWithAuthority<never>(bot, method, { botId: bot.id })
  // One value per bot, replaced by each read that lands.
  const lastValues = new Map<string, T>()

  const entryFor = (bot: BotRef): BotReadEntry<T> => {
    const key = botRefKey(bot)
    let entry = entries.get(key)
    if (!entry) {
      const ref = { hostId: bot.hostId, id: bot.id }
      entry = {
        bot: ref,
        value: lastValues.get(key) ?? null,
        failure: null,
        error: null,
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
        settled: new Set()
      }
      entries.set(key, entry)
    }
    return entry
  }

  const finish = (
    entry: BotReadEntry<T>,
    waiter: BotSettledWaiter<T>,
    settled: BotReadSettled<T>
  ): void => finishBotSettledWaiter(entry.settled, waiter, settled)

  const read = async (key: string, entry: BotReadEntry<T>, whole: boolean): Promise<void> => {
    const current = ++entry.latest
    entry.inFlight = true
    entry.missed = false
    entry.startedAt = Date.now()
    // Parts only onto a good value: after a failed read, what it missed is unknown.
    const previous = entry.value
    const ask = botReadLoadAsk(
      whole ? 'whole' : entry.parts,
      entry.more.length > 0,
      Boolean(previous && !entry.failure)
    )
    const waiters = entry.more
    entry.parts = null
    entry.more = []
    let landed: T | null = null
    const live = (): boolean => current === entry.latest && entries.get(key) === entry
    const show = (shown: T): void => {
      if (live() && shown !== entry.value) {
        entry.value = shown
        entry.listeners.forEach((listener) => listener())
      }
    }
    // A read's value; true when its surfaces must be told (an unchanged answer tells no one).
    const land = (value: T | null): boolean => {
      const first = !entry.landed
      entry.landed = true
      // Kept on every landing: a value `show` already put up lands unchanged, and is still the newest.
      keepLastValue(lastValues, key, value, keepLast)
      if (value !== entry.value || entry.failure || first) {
        entry.value = value
        entry.failure = null
        entry.error = null
        return true
      }
      return false
    }
    // Waiters asked before this read began; decided before any listener runs, so one unsubscribing
    // can't turn a success into a disposal. A result at or past a waiter's deadline is uncertain.
    const settle = (settled: BotReadSettled<T>): void => {
      if (entry.settled.size === 0) {
        return
      }
      const at = performance.now()
      for (const waiter of entry.settled) {
        if (waiter.minSequence <= current) {
          finish(entry, waiter, at >= waiter.deadline ? { ok: false } : settled)
        }
      }
    }
    const notify = (): void => entry.listeners.forEach((listener) => listener())
    try {
      const value = options
        ? await options.load(entry.bot, previous, ask, show, live, () => entry.again)
        : await readDefault(entry.bot).then(({ result, authority }) =>
            // A reply no one shows any more is not compared.
            live() ? reuseEqualJson(previous, pick(result, authority)) : previous
          )
      if (live()) {
        const changed = land(value)
        landed = value
        settle(value !== null ? { ok: true, value } : { ok: false })
        if (changed) {
          notify()
        }
      }
    } catch (error) {
      let changed = false
      // What a read with a failed Show more read stands; that ask fails (its caller says so).
      if (error instanceof BotReadMoreFailed && live()) {
        changed = land(error.landed)
      }
      // A failed read of only more fails just that ask (its caller says so); the list stands.
      const onlyMore = (!ask.whole && ask.parts.length === 0) || error instanceof BotReadMoreFailed
      const forget = (): boolean => lastValues.delete(key)
      changed = noteReadError(error, failure, entry, !onlyMore && live(), forget) || changed
      if (!onlyMore && live() && entry.failure !== 'failed') {
        entry.failure = 'failed'
        changed = true
      }
      // Any failed read is uncertain to a settled ask, a partial value landed or not.
      if (live()) {
        settle({ ok: false })
      }
      if (changed) {
        notify()
      }
    } finally {
      waiters.forEach((tell) => tell(landed))
      tellBotReadPending(entry, pendingListeners, () => {
        entry.inFlight = false
        if (entry.again && entries.get(key) === entry) {
          entry.again = false
          schedule(key, entry, entry.more.length > 0)
        }
      })
    }
  }

  // Asks from one commit's consumers, and those while a read runs, share one read.
  const request = (bot: BotRef, named?: readonly string[] | null): void => {
    const entry = entryFor(bot)
    entry.parts = addBotReadAsk(entry.parts, options ? named : null, options?.maxParts ?? 0)
    if (entry.parts) {
      schedule(botRefKey(bot), entry)
    }
  }

  const requestSettled = (
    bot: BotRef,
    deadline = performance.now() + BOT_READ_SETTLE_MS,
    canStart?: () => boolean
  ): Promise<BotReadSettled<T>> => {
    const key = botRefKey(bot)
    const entry = entries.get(key)
    const remaining = deadline - performance.now()
    // Only an entry a surface holds is ever disposed, so no ask may create or keep one by itself.
    if (!entry || entry.listeners.size === 0 || remaining <= 0) {
      return Promise.resolve({ ok: false })
    }
    return new Promise((resolve) => {
      const waiter: BotSettledWaiter<T> = {
        minSequence: entry.latest + 1,
        deadline,
        canStart,
        timer: null,
        resolve
      }
      // Armed at the ask: it covers a read still running, the minimum gap and the read itself.
      waiter.timer = setTimeout(() => finish(entry, waiter, { ok: false }), remaining)
      entry.settled.add(waiter)
      if (!canStart) {
        entry.parts = 'whole'
      }
      schedule(key, entry)
    })
  }

  const requestMore = (bot: BotRef): Promise<T | null> => {
    const entry = entryFor(bot)
    return new Promise((tell) => {
      entry.more.push(tell)
      schedule(botRefKey(bot), entry, true)
    })
  }

  /** `now`: an owner's ask for more, which waits for no gap. */
  const schedule = (key: string, entry: BotReadEntry<T>, now = false): void => {
    if (entry.inFlight) {
      entry.again = true
      return
    }
    if (entry.scheduled && !(now && entry.timer)) {
      return
    }
    if (entry.timer) {
      clearTimeout(entry.timer)
    }
    tellBotReadPending(entry, pendingListeners, () => (entry.scheduled = true))
    const start = (): void => {
      entry.scheduled = false
      entry.timer = null
      // The last surface may have closed since the ask.
      if (entries.get(key) !== entry) {
        return
      }
      const whole = qualifyBotSettledWaiters(entry.settled)
      if (whole || entry.parts || entry.more.length > 0) {
        void read(key, entry, whole)
      } else if (!isBotReadPending(entry)) {
        pendingListeners.forEach((listener) => listener())
      }
    }
    const wait = now ? 0 : entry.startedAt + minIntervalMs - Date.now()
    if (wait > 0) {
      entry.timer = setTimeout(start, wait)
    } else {
      entry.timer = null
      queueMicrotask(start)
    }
  }

  return {
    kinds,
    request,
    requestMore,
    requestSettled,
    partsOf: (scope, bot) =>
      options?.partsOf(scope, bot.id, entries.get(botRefKey(bot))?.value ?? null) ?? null,
    subscribe: (bot, listener) => {
      const key = botRefKey(bot)
      const entry = entryFor(bot)
      entry.listeners.add(listener)
      return () => {
        entry.listeners.delete(listener)
        if (entry.listeners.size === 0 && entries.get(key) === entry) {
          // Nothing lands after the last surface closes.
          entry.latest += 1
          if (entry.timer) {
            clearTimeout(entry.timer)
          }
          entry.more.splice(0).forEach((tell) => tell(null))
          for (const waiter of entry.settled) {
            finish(entry, waiter, { ok: false })
          }
          entries.delete(key)
        }
      }
    },
    // A surface's first render reads before it subscribes, so the kept value answers until then.
    snapshot: (key) => (entries.has(key) ? entries.get(key)?.value : lastValues.get(key)) ?? null,
    state: (key) => {
      const entry = entries.get(key)
      if (!entry) {
        return lastValues.has(key) ? 'ready' : 'loading'
      }
      return entry.value ? 'ready' : (entry.failure ?? 'loading')
    },
    landed: (key) => entries.get(key)?.landed ?? false,
    reading: (key) => Boolean(entries.get(key)?.inFlight || entries.get(key)?.scheduled),
    ...botReadPendingApi(entries, pendingListeners),
    errorSnapshot: (key) => entries.get(key)?.error ?? null,
    refreshFailed: (key) => {
      const entry = entries.get(key)
      return Boolean(entry?.value) && entry?.failure === 'failed'
    }
  }
}
