// A value per bot that each bot host keeps (new Up next suggestions, own chats), for the
// bot's sidebar row: one read per host on first use and again on its host's botsChanged.
import { useEffect, useSyncExternalStore } from 'react'
import {
  botChangeBotIds,
  type BotChangeKind,
  type BotChangeScope
} from '../../../shared/bots/core/bot-change-scope'
import type { RpcMethodName } from '../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from './bots-changed-window-event'
import { botHostTarget, forEachBotHost, type BotRef } from './bot-hosts'

type ByBot<T> = Readonly<Record<string, T>>

export type BotHostPerBotRead<T> = {
  /** Same last publication as useValue, including while refreshing. Use peek for confirmed data. */
  lastValue: (bot: BotRef) => T | undefined
  /** The bot's value; undefined when none, or from a host without the method. */
  useValue: (bot: BotRef | null) => T | undefined
  /** Null until confirmed, undefined for a confirmed empty answer. */
  useCurrent: (bot: BotRef) => T | undefined | null
  /** Whether this bot's host has answered at all, so an absent value means none. */
  useAnswered: (bot: BotRef | null) => boolean
  /** Every host's values, by host then bot id. Passing enabled=false avoids starting reads. */
  useAll: <R>(enabled: boolean, select: (values: ReadonlyMap<ExecutionHostId, ByBot<T>>) => R) => R
  /** Outside React and never reading: the bot's value only while it is current, else undefined. */
  peek: (bot: BotRef) => { value: T | undefined } | undefined
  /** Reads the host's values again now. */
  read: (hostId: ExecutionHostId) => Promise<void>
}

/** What a host's next read covers: every bot, or only the bots a notice named. */
type Wanted = 'all' | ReadonlySet<string>

const joinWanted = (a: Wanted | null, b: Wanted): Wanted =>
  a === null ? b : a === 'all' || b === 'all' ? 'all' : new Set([...a, ...b])

/** `method` answers every bot's value on its host; `pick` takes them out of the answer. */
export function createBotHostPerBotRead<T, Answer>(args: {
  method: RpcMethodName
  /** The kinds of change that can move the values. */
  kinds: readonly BotChangeKind[]
  pick: (answer: Answer) => ByBot<T>
  /** An unchanged answer keeps the last one, so rows that read it don't re-render. */
  same: (a: T, b: T) => boolean
  /** The method answers `{ botIds }` for those bots only, so a notice naming bots reads only them. An
   *  older host answers every bot; only the named ones are taken. */
  scoped?: { maxIds: number }
  /** Invalidate derived snapshots before notifying subscribers. */
  onPublish?: (before: ByBot<T> | undefined, after: ByBot<T>, wanted: Wanted) => void
  /** Skip per-bot reads for bots owned by another window so main makes zero reads for popped-out bots. */
  shouldReadBot?: (hostId: ExecutionHostId, botId: string) => boolean
  /** Skip whole-host reads when this window owns no bot on that host. */
  shouldReadHost?: (hostId: ExecutionHostId) => boolean
}): BotHostPerBotRead<T> {
  const { method, kinds, pick, same, scoped, shouldReadBot, shouldReadHost } = args
  // Keyed by host, then bot id: ids are random per host.
  let byHost: ReadonlyMap<ExecutionHostId, ByBot<T>> = new Map()
  // One read in flight per host; what is asked meanwhile joins a single read after it, so every
  // notice is answered by a read that started after it and no host is read twice at once.
  type ReadState = { active: Wanted; next: Wanted | null; done: Promise<void> }
  const reads = new Map<ExecutionHostId, ReadState>()
  // A failed read may have left any bot stale: the host's next read is every bot's.
  const owesAll = new Set<ExecutionHostId>()
  // Bots skipped while owned by another window; caught up once they return here.
  const skippedByHost = new Map<ExecutionHostId, Set<string>>()
  const listeners = new Set<() => void>()
  let stopListening: (() => void) | null = null
  // Moves whenever listening starts or stops: an answer is current only within the listen it was
  // asked in, since changes in a gap go unheard.
  let listenGeneration = 0

  const sameAll = (a: ByBot<T> | undefined, b: ByBot<T>) => {
    if (!a) {
      return false
    }
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => {
        const [x, y] = [a[key], b[key]]
        return x !== undefined && y !== undefined && same(x, y)
      })
    )
  }

  const keepUnchanged = (last: ByBot<T> | undefined, answer: ByBot<T>): ByBot<T> =>
    Object.fromEntries(
      Object.entries(answer).map(([id, value]) => {
        const before = last?.[id]
        return [id, before !== undefined && same(before, value) ? before : value]
      })
    )

  const readOnce = async (hostId: ExecutionHostId, wanted: Wanted): Promise<void> => {
    if (wanted === 'all' && shouldReadHost && !shouldReadHost(hostId)) {
      return
    }
    const askedIn = stopListening === null ? null : listenGeneration
    try {
      const params = wanted === 'all' ? undefined : { botIds: [...wanted] }
      const picked = pick(await callRuntimeRpc<Answer>(botHostTarget(hostId), method, params))
      const kept = byHost.get(hostId)
      const answer = keepUnchanged(kept, picked)
      let values = answer
      if (wanted !== 'all') {
        const merged: Record<string, T> = { ...kept }
        for (const botId of wanted) {
          const value = answer[botId]
          if (value === undefined) {
            delete merged[botId]
          } else {
            merged[botId] = value
          }
        }
        values = merged
      }
      if (askedIn !== listenGeneration) {
        owesAll.add(hostId)
      } else if (wanted === 'all') {
        owesAll.delete(hostId)
      }
      if (sameAll(kept, values)) {
        return
      }
      args.onPublish?.(kept, values, wanted)
      byHost = new Map(byHost).set(hostId, values)
      listeners.forEach((listener) => listener())
    } catch {
      owesAll.add(hostId)
    }
  }

  // Every bot until the host has an answer (a named read can't drop removed bots), after a failure,
  // or once joined notices name more bots than one read may.
  const coverage = (hostId: ExecutionHostId, next: Wanted): Wanted =>
    next === 'all' ||
    !byHost.has(hostId) ||
    owesAll.has(hostId) ||
    !scoped ||
    next.size > scoped.maxIds
      ? 'all'
      : next

  const readFor = (hostId: ExecutionHostId, wanted: Wanted): Promise<void> => {
    const running = reads.get(hostId)
    if (running) {
      running.next = joinWanted(running.next, wanted)
      listeners.forEach((listener) => listener())
      return running.done
    }
    const state: ReadState = {
      active: wanted,
      next: wanted,
      done: Promise.resolve()
    }
    reads.set(hostId, state)
    state.done = (async () => {
      for (let next = state.next; next; next = state.next) {
        state.next = null
        state.active = coverage(hostId, next)
        listeners.forEach((listener) => listener())
        await readOnce(hostId, state.active)
      }
      reads.delete(hostId)
      listeners.forEach((listener) => listener())
    })()
    return state.done
  }

  const read = (hostId: ExecutionHostId): Promise<void> => readFor(hostId, 'all')

  const readChanged = (hostId: ExecutionHostId, scope: BotChangeScope | undefined): void => {
    const botIds = botChangeBotIds(scope, kinds)
    if (botIds?.length === 0) {
      return
    }
    if (botIds && shouldReadBot) {
      const kept: string[] = []
      for (const id of botIds) {
        if (shouldReadBot(hostId, id)) {
          kept.push(id)
        } else {
          let skipped = skippedByHost.get(hostId)
          if (!skipped) {
            skipped = new Set()
            skippedByHost.set(hostId, skipped)
          }
          skipped.add(id)
        }
      }
      if (kept.length === 0) {
        return
      }
      void readFor(hostId, scoped ? new Set(kept) : 'all')
      return
    }
    if (!botIds && shouldReadHost && !shouldReadHost(hostId)) {
      owesAll.add(hostId)
      return
    }
    void readFor(hostId, scoped && botIds ? new Set(botIds) : 'all')
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    if (listeners.size === 1) {
      listenGeneration += 1
      stopListening = onBotsChanged(readChanged, undefined, { kinds })
      void forEachBotHost(({ hostId }) => read(hostId))
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stopListening?.()
        stopListening = null
        listenGeneration += 1
        // Changes from now go unheard: every host's next read is every bot's.
        byHost.forEach((_values, hostId) => owesAll.add(hostId))
      }
    }
  }
  const subscribeNoop = (): (() => void) => () => {}
  const emptySnapshot = new Map<ExecutionHostId, ByBot<T>>()

  function useBotValue(bot: BotRef | null, confirmed: boolean) {
    const snapshot = () => {
      if (!bot) {
        return undefined
      }
      const { hostId, id } = bot
      if (confirmed) {
        const read = reads.get(hostId)
        if (
          !stopListening ||
          !byHost.has(hostId) ||
          owesAll.has(hostId) ||
          skippedByHost.get(hostId)?.has(id) ||
          read?.active === 'all' ||
          read?.active.has(id) ||
          read?.next === 'all' ||
          read?.next?.has(id)
        ) {
          return null
        }
      }
      return byHost.get(hostId)?.[id]
    }
    const value = useSyncExternalStore(bot ? subscribe : subscribeNoop, snapshot, snapshot)
    const hostId = bot?.hostId ?? null
    const botId = bot?.id ?? null
    useEffect(() => {
      if (!hostId || !botId) {
        return
      }
      const skipped = skippedByHost.get(hostId)
      if (!skipped?.delete(botId)) {
        return
      }
      if (skipped.size === 0) {
        skippedByHost.delete(hostId)
      }
      void readFor(hostId, scoped ? new Set([botId]) : 'all')
    }, [hostId, botId])
    return value
  }

  return {
    lastValue: (bot) => byHost.get(bot.hostId)?.[bot.id],
    useValue: (bot) => useBotValue(bot, false) ?? undefined,
    useCurrent: (bot) => useBotValue(bot, true),
    useAnswered: (bot) => {
      const answered = () => bot !== null && byHost.has(bot.hostId)
      return useSyncExternalStore(bot ? subscribe : subscribeNoop, answered, answered)
    },
    useAll: (enabled, select) => {
      const getSnapshot = () => select(enabled ? byHost : emptySnapshot)
      return useSyncExternalStore(enabled ? subscribe : subscribeNoop, getSnapshot, getSnapshot)
    },
    peek: (bot) => {
      const values = byHost.get(bot.hostId)
      // Current means answered, heard since (someone listens), not failed since, and no notice
      // still being read: a value that may be stale reads as not known.
      const current =
        values !== undefined &&
        stopListening !== null &&
        !owesAll.has(bot.hostId) &&
        !reads.has(bot.hostId)
      return current ? { value: values[bot.id] } : undefined
    },
    read
  }
}

export type BotHostUnseenCounts = {
  /** The bot's count; 0 when none, or from a host without the method. */
  useCount: (bot: BotRef | null) => number
  read: (hostId: ExecutionHostId) => Promise<void>
}

/** `method` answers `{ unseen: Record<botId, number> }` for every bot on its host. */
export function createBotHostUnseenCounts(
  method: RpcMethodName,
  kinds: readonly BotChangeKind[],
  ownershipFilter?: {
    readonly shouldReadBot?: (hostId: ExecutionHostId, botId: string) => boolean
    readonly shouldReadHost?: (hostId: ExecutionHostId) => boolean
  }
): BotHostUnseenCounts {
  const counts = createBotHostPerBotRead<number, { unseen: Record<string, number> }>({
    method,
    kinds,
    pick: (answer) => answer.unseen,
    same: (a, b) => a === b,
    ...ownershipFilter
  })
  return { useCount: (bot) => counts.useValue(bot) ?? 0, read: counts.read }
}
