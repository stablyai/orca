// One host read about a bot (its Activity, its chats tree, its Items), shared by every surface showing
// that bot. Ordinary reads serialize and may supersede a stalled automatic retry.
import { documentHidden } from '@/lib/bots/hosts/bot-visibility-listener'
import { createBotReadRetry } from '@/lib/bots/hosts/bot-read-retry'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { isBotLeaving } from '../move/bot-move-runs'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import type { BotChangeKind, BotChangeScope } from '#shared/bots/core/bot-change-scope'
import { BotReadMoreFailed } from '#shared/bots/core/bot-read-more-failed'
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
  createBotHostKeptValues,
  createBotReadEntry,
  isBotReadPending,
  tellBotReadPending,
  type BotReadEntry
} from './bot-host-read-entry'

export type { BotReadSettled } from './bot-read-settled'

/** One host read about a bot (its Activity, its chats tree), shared by every surface showing that bot. */
export type BotHostRead<T> = {
  /** The kinds of change to the bot that can change this read. */
  kinds: readonly BotChangeKind[]
  /** `parts`: only these changed (`BotHostReadOptions`); absent: read whole. */
  request: (bot: BotRef, parts?: readonly string[] | null | 'background' | 'poll') => void
  /** Starts a failed whole read in an admitted retry slot; superseding reads take precedence. */
  retryFailed: (key: string) => Promise<void> | undefined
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
  /** Wall-clock ms when a whole read last landed for this bot (0 until one lands). */
  lastLandedAt: (key: string) => number
  /** An ordinary read is scheduled or in flight. A retry can be superseded. */
  reading: (key: string) => boolean
  /** A notice arrived while the window was hidden and has not yet started a refresh. */
  hasMissed: (key: string) => boolean
  /** Reading, or owed a read a hidden window deferred: the value may be behind. */
  pending: (key: string) => boolean
  /** Told when this bot's `pending` flips, separately from its value. */
  subscribePending: (key: string, listener: () => void) => () => void
  /** A notice the window deferred while hidden; pending until a covering read starts. */
  noteMissed: (bot: BotRef, parts: readonly string[] | null) => void
}

export type BotHostReadState = 'loading' | 'ready' | 'failed'

/** The reads whose params are only the bot. */
type BotReadMethod =
  | 'bots.activity'
  | 'bots.chatTree'
  | 'bots.items.owner.list'
  | 'bots.wishes.list'
  | 'bots.projectChoices'
  | 'pairedServerAsks.list'

export function createBotHostRead<T, Method extends BotReadMethod>(
  method: Method,
  /** The default read's value, from its reply and the host incarnation it was sent to. */
  pick: (result: RpcResultByMethod[Method], authority: BotReadAuthority) => T,
  failure: string,
  kinds: readonly BotChangeKind[],
  minIntervalMs?: number,
  keepLast?: boolean | number,
  options?: BotHostReadOptions<T>
): BotHostRead<T>
/** A read with its own `load`, so `pick` never runs. */
export function createBotHostRead<T>(
  method: BotReadMethod,
  pick: (result: RpcResultByMethod[BotReadMethod]) => unknown,
  failure: string,
  kinds: readonly BotChangeKind[],
  minIntervalMs: number,
  keepLast: boolean | number,
  options: BotHostReadOptions<T> & Required<Pick<BotHostReadOptions<T>, 'load'>>
): BotHostRead<T>
export function createBotHostRead<T>(
  method: BotReadMethod,
  pick: (result: RpcResultByMethod[BotReadMethod], authority: BotReadAuthority) => T,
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
  const pendingListeners = new Map<string, Set<() => void>>()
  const readDefault = (bot: BotRef, background: boolean) =>
    callBotRpcWithAuthority(bot, method, { botId: bot.id }, background)
  // Closed-surface cache only (active entries live in `entries` and never consume the kept budget).
  const keptValues = createBotHostKeptValues<T>(
    keepLast,
    options?.compactForKeep,
    options?.compactKeepLimit
  )

  const entryFor = (bot: BotRef): BotReadEntry<T> => {
    const key = botRefKey(bot)
    let entry = entries.get(key)
    if (!entry) {
      entry = createBotReadEntry({ hostId: bot.hostId, id: bot.id }, keptValues.take(key))
      entries.set(key, entry)
    }
    return entry
  }

  const finish = (
    entry: BotReadEntry<T>,
    waiter: BotSettledWaiter<T>,
    settled: BotReadSettled<T>
  ): void => finishBotSettledWaiter(entry.settled, waiter, settled)

  const read = async (
    key: string,
    entry: BotReadEntry<T>,
    whole: boolean | 'retry'
  ): Promise<void> => {
    const current = ++entry.latest
    entry.inFlight = whole === 'retry' ? 'retry' : true
    entry.startedAt = Date.now()
    // Parts only onto a good value: after a failed read, what it missed is unknown.
    const previous = entry.value
    const waiting = whole ? 'whole' : entry.parts
    entry.retry?.reset(whole !== 'retry' && waiting !== 'poll')
    const returning = waiting === 'background'
    const ask = botReadLoadAsk(
      returning && entry.landed && entry.missed instanceof Set ? entry.missed : waiting,
      entry.more.length > 0,
      Boolean(previous && !entry.failure)
    )
    ask.background ||= (returning || whole === 'retry') && !ask.more
    ask.pageUnmoved = !entry.landed || !!entry.failure || !!entry.missed
    consumeMissed(entry, ask.whole ? null : ask.parts)
    const reportWholeRead = ask.whole
      ? options?.watchWholeRead?.(key, whole === 'retry' || waiting === 'poll')
      : undefined
    const waiters = entry.more
    entry.parts = null
    entry.more = []
    for (const waiter of waiters) {
      entry.inFlightMore.add(waiter)
    }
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
      entry.retry?.reset()
      if (ask.whole) {
        entry.lastLandedAt = Date.now()
      }
      if (value !== entry.value || entry.failure || first) {
        entry.value = value
        entry.failure = null
        return true
      }
      return false
    }
    // Waiters asked before this read began; decided before any listener runs, so one unsubscribing
    // can't turn a success into a disposal. A result at or past a waiter's deadline is uncertain.
    const settle = (settled: BotReadSettled<T>, error?: unknown): void => {
      reportWholeRead?.(settled.ok, error)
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
      const value = options?.load
        ? await options.load(entry.bot, previous, ask, show, live, () => entry.again)
        : await readDefault(entry.bot, whole === 'retry').then(({ result, authority }) =>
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
      console.error(failure, error)
      let changed = false
      // What a read with a failed Show more read stands; that ask fails (its caller says so).
      if (error instanceof BotReadMoreFailed && live()) {
        changed = land(error.landed)
      }
      // A failed read of only more fails just that ask (its caller says so); the list stands.
      const onlyMore = (!ask.whole && ask.parts.length === 0) || error instanceof BotReadMoreFailed
      // A bot that has just moved away leaves the list in a moment.
      const isGone =
        isBotLeaving(entry.bot) &&
        error instanceof RuntimeRpcCallError &&
        [error.code, error.message].includes('bot_not_found')
      if (!onlyMore && !isGone && live()) {
        changed = entry.failure !== 'failed'
        entry.failure = 'failed'
        if (options?.retryRefresh && entry.value) {
          entry.retry ??= createBotReadRetry(entry.bot.hostId, options.retryRefresh)
          entry.retry.schedule(error, () => retryFailed(key))
        }
      }
      // Any failed read is uncertain to a settled ask, a partial value landed or not.
      if (live()) {
        settle({ ok: false }, error)
      }
      if (changed) {
        notify()
      }
    } finally {
      for (const tell of waiters) {
        if (entry.inFlightMore.delete(tell)) {
          tell(landed)
        }
      }
      tellBotReadPending(entry, pendingListeners.get(key), () => {
        if (whole === 'retry' && !live()) {
          return
        }
        entry.inFlight = false
        if (entry.again && entries.get(key) === entry) {
          entry.again = false
          schedule(key, entry, entry.more.length > 0)
        }
      })
    }
  }

  // Asks from one commit's consumers, and those while a read runs, share one read.
  const request: BotHostRead<T>['request'] = (bot, named) => {
    const entry = entryFor(bot)
    const max = options?.maxParts ?? 0
    const hadParts = entry.parts instanceof Set
    if (named === 'poll') {
      entry.parts = entry.parts && entry.parts !== 'poll' ? 'whole' : 'poll'
    } else if (named === 'background' && entry.parts instanceof Set) {
      entry.missed = addBotReadAsk(entry.missed, [...entry.parts], max)
      entry.parts = 'background'
    } else if (entry.parts === 'background' && Array.isArray(named)) {
      entry.missed = addBotReadAsk(entry.missed, named, max)
    } else {
      entry.parts = addBotReadAsk(entry.parts, options?.partsOf ? named : null, max)
    }
    if (entry.parts) {
      schedule(botRefKey(bot), entry)
      if (entry.parts === 'whole' && (named === null || Array.isArray(named) || hadParts)) {
        entry.missed = 'whole'
      }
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
    const key = botRefKey(bot)
    const entry = entries.get(key)
    if (!entry || entry.listeners.size === 0) {
      return Promise.resolve(null)
    }
    return new Promise((tell) => {
      entry.more.push(tell)
      schedule(key, entry, true)
    })
  }

  /** `now`: an owner's ask for more, which waits for no gap. */
  const schedule = (key: string, entry: BotReadEntry<T>, now = false): void => {
    if (entry.inFlight && (entry.inFlight !== 'retry' || entry.parts === 'poll')) {
      entry.again = true
      return
    }
    if (entry.scheduled && !(now && entry.timer)) {
      return
    }
    if (entry.timer) {
      clearTimeout(entry.timer)
    }
    tellBotReadPending(entry, pendingListeners.get(key), () => markScheduled(entry))
    const start = (): void => {
      entry.scheduled = false
      entry.timer = null
      // The last surface may have closed since the ask.
      if (entries.get(key) !== entry) {
        return
      }
      const whole = qualifyBotSettledWaiters(entry.settled)
      if (!whole && !entry.more.length && documentHidden()) {
        deferHiddenReturn(entry)
      }
      if (whole || entry.parts || entry.more.length > 0) {
        void read(key, entry, whole)
      } else if (!isBotReadPending(entry)) {
        pendingListeners.get(key)?.forEach((listener) => listener())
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

  const retryFailed: BotHostRead<T>['retryFailed'] = (key) => {
    const entry = entries.get(key)
    if (!entry?.failure || !entry.listeners.size || isBotReadPending(entry)) {
      return undefined
    }
    const attempt = read(key, entry, 'retry')
    pendingListeners.get(key)?.forEach((listener) => listener())
    return attempt
  }

  return {
    kinds,
    request,
    retryFailed,
    requestMore,
    requestSettled,
    partsOf: (scope, bot) =>
      options?.partsOf?.(scope, bot.id, entries.get(botRefKey(bot))?.value ?? null) ?? null,
    subscribe: (bot, listener) => {
      const key = botRefKey(bot)
      const entry = entryFor(bot)
      entry.listeners.add(listener)
      return () => {
        entry.listeners.delete(listener)
        if (entry.listeners.size === 0 && entries.get(key) === entry) {
          // Nothing lands after the last surface closes.
          entry.latest += 1
          entry.retry?.reset()
          if (entry.timer) {
            clearTimeout(entry.timer)
          }
          keptValues.keepClosed(key, entry.value)
          const inflight = [...entry.inFlightMore]
          entry.inFlightMore.clear()
          inflight.forEach((tell) => tell(null))
          entry.more.splice(0).forEach((tell) => tell(null))
          for (const waiter of entry.settled) {
            finish(entry, waiter, { ok: false })
          }
          entries.delete(key)
        }
      }
    },
    // A surface's first render reads before it subscribes, so the kept value answers until then.
    snapshot: (key) => (entries.has(key) ? entries.get(key)?.value : keptValues.peek(key)) ?? null,
    state: (key) => {
      const entry = entries.get(key)
      if (!entry) {
        return keptValues.has(key) ? 'ready' : 'loading'
      }
      return entry.value ? 'ready' : (entry.failure ?? 'loading')
    },
    landed: (key) => entries.get(key)?.landed ?? false,
    lastLandedAt: (key) => entries.get(key)?.lastLandedAt ?? 0,
    reading: (key) => Boolean(entries.get(key)?.inFlight === true || entries.get(key)?.scheduled),
    hasMissed: (key) => Boolean(entries.get(key)?.missed),
    ...botReadPendingApi(entries, pendingListeners, options?.maxParts ?? 0),
    refreshFailed: (key) => {
      const entry = entries.get(key)
      return Boolean(entry?.value) && entry?.failure === 'failed'
    }
  }
}

function markScheduled<T>(entry: BotReadEntry<T>): void {
  // A late retry must neither publish over the new read nor clear its in-flight state.
  if (entry.inFlight === 'retry') {
    entry.latest++
    entry.inFlight = false
    entry.again = false
  }
  entry.scheduled = true
}

function deferHiddenReturn<T>(entry: BotReadEntry<T>): void {
  if (entry.failure && entry.parts instanceof Set) {
    entry.missed = 'whole'
    entry.parts = null
  } else if (entry.parts === 'background') {
    entry.parts = null
  }
}

function consumeMissed<T>(entry: BotReadEntry<T>, parts: readonly string[] | null): void {
  const missed = entry.missed
  if (parts && missed instanceof Set) {
    parts.forEach((part) => missed.delete(part))
  }
  if (!parts || (missed instanceof Set && !missed.size)) {
    entry.missed = null
  }
}
