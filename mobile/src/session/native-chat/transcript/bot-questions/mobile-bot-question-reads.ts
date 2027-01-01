// The items behind a chat's open questions, read once and kept while the app runs, so a question that
// was answered draws as answered the moment its row comes back. One watch per bot, however many rows.
import { AppState } from 'react-native'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { BotItemQuestionParseCache } from '#shared/bots/items/bot-item-question-answers'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import { startHostBotRefresh } from '../../../../bots/core/host-bot-refresh'
import { executionHostOfBotsKey } from '../../../../bots/core/host-bots-read'
import { readBotItem } from '../../../../bots/items/bot-item-operations'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { missingBotQuestions, readBotQuestionHistory } from './mobile-bot-question-history'
import {
  mobileBotQuestionState,
  type MobileBotQuestionCache,
  type MobileBotQuestionRead,
  type MobileBotQuestionState
} from './mobile-bot-question-state'

const MAX_READS = 200
/** `gone`: the host no longer has the item. */
type Read = MobileBotQuestionRead | 'gone'
type Published = (MobileBotQuestionRead & { ticket: number }) | 'gone'
type ReadStamp = number | 'gone' | null
const reads = new Map<string, Published>()
const questionsByEvents: MobileBotQuestionCache = new WeakMap()
const listeners = new Map<
  string,
  {
    rows: Set<() => void>
    parsed: BotItemQuestionParseCache
  }
>()
const readKey = (hostKey: string, uid: string): string => `${hostKey}\0${uid}`

function publish(key: string, read: Read, ticket: number): void {
  reads.delete(key)
  reads.set(key, read === 'gone' ? read : { ...read, ticket })
  if (reads.size > MAX_READS) {
    const oldest = reads.keys().next().value
    if (oldest !== undefined) {
      reads.delete(oldest)
      landed.delete(oldest)
      failed.delete(oldest)
    }
  }
  listeners.get(key)?.rows.forEach((listener) => listener())
}

/** Raised per read, so a slow one never undoes a newer one. */
let asked = 0
const landed = new Map<string, number>()
/** Newest failed read ticket per key; while above `landed`, the watch stays unlisted and retries. */
const failed = new Map<string, number>()

function noteFailed(key: string, ticket: number): void {
  if (ticket <= (landed.get(key) ?? 0)) {
    return
  }
  if (ticket > (failed.get(key) ?? 0)) {
    failed.delete(key)
    failed.set(key, ticket)
    if (failed.size > MAX_READS) {
      const oldest = failed.keys().next().value
      if (oldest !== undefined) {
        failed.delete(oldest)
      }
    }
  }
}

function sameRead(left: Read | undefined, right: Read): boolean {
  if (left === right) {
    return true
  }
  if (left === undefined || left === 'gone' || right === 'gone') {
    return false
  }
  return (
    left.earlier === right.earlier &&
    left.item.version === right.item.version &&
    left.item.status === right.item.status &&
    left.item.waitingAsk === right.item.waitingAsk &&
    left.item.lastEventId === right.item.lastEventId &&
    (left.events === right.events ||
      (left.events.length === right.events.length &&
        left.events.every((event, index) => event.id === right.events[index]?.id))) &&
    JSON.stringify(left.item.question ?? null) === JSON.stringify(right.item.question ?? null)
  )
}

/** Reads the item again, with its history back to `questionIds`, which an answer can push off the
 *  newest page. What was read before is kept, so a notice reads only what is new. */
export async function rereadMobileBotQuestion(
  client: RpcClient,
  hostKey: string,
  uid: string,
  questionIds: readonly (string | undefined)[]
): Promise<Read | null> {
  const ticket = ++asked
  const key = readKey(hostKey, uid)
  try {
    const page = await readBotItem(client, uid, { newest: true })
    if (page.kind !== 'read' && !page.notFound) {
      noteFailed(key, ticket)
      return null
    }
    const read =
      page.kind === 'read'
        ? await readBotQuestionHistory(client, uid, questionIds, reads.get(key), page.value)
        : ('gone' as const)
    if (ticket > (landed.get(key) ?? 0)) {
      landed.set(key, ticket)
      if (ticket >= (failed.get(key) ?? 0)) {
        failed.delete(key)
      }
      const prev = reads.get(key)
      if (!sameRead(prev, read)) {
        publish(key, read, ticket)
      } else if (prev !== undefined) {
        reads.delete(key)
        reads.set(key, prev)
      }
    }
    return read
  } catch (error) {
    noteFailed(key, ticket)
    throw error
  }
}

type Watch = {
  /** Per item, the question of each row that watches it. */
  uids: Map<string, (string | undefined)[]>
  read: (uid: string) => void
  stop: () => void
}
const watches = new WeakMap<RpcClient, Map<string, Watch>>()

function watchQuestion(
  client: RpcClient,
  hostKey: string,
  botId: string,
  uid: string,
  questionId: string | undefined
): () => void {
  let bots = watches.get(client)
  if (!bots) {
    bots = new Map()
    watches.set(client, bots)
  }
  const key = `${hostKey}\0${botId}`
  let watch = bots.get(key)
  if (!watch) {
    const executionHost = executionHostOfBotsKey(hostKey)
    const eventsFromThisHost =
      executionHost === undefined || executionHost === LOCAL_EXECUTION_HOST_ID
    const uids: Watch['uids'] = new Map()
    const inFlight = new Set<string>()
    const pending = new Set<string>()
    const read = (one: string): void => {
      if (inFlight.has(one)) {
        pending.add(one)
        return
      }
      inFlight.add(one)
      void rereadMobileBotQuestion(client, hostKey, one, uids.get(one) ?? [])
        .catch(() => null)
        .finally(() => {
          inFlight.delete(one)
          if (pending.delete(one) && uids.has(one)) {
            read(one)
          }
        })
    }
    const needsRead = (one: string, ids: readonly (string | undefined)[]): boolean => {
      const itemKey = readKey(hostKey, one)
      const cached = reads.get(itemKey)
      return (
        (failed.get(itemKey) ?? 0) > (landed.get(itemKey) ?? 0) ||
        cached === undefined ||
        (cached !== 'gone' && missingBotQuestions(cached, ids) !== null)
      )
    }
    watch = {
      uids,
      read,
      stop: startHostBotRefresh({
        client,
        appState: AppState,
        eventsFromThisHost,
        // An older page that failed is read again, as a failed read is.
        listed: () => [...uids].every(([one, ids]) => !needsRead(one, ids)),
        interest: () => ({ botId, kinds: ['items'] }),
        refresh: (changed, reason) => {
          const named = reason === 'unlisted' ? undefined : changed?.itemUids?.[botId]
          for (const [one, ids] of uids) {
            const shouldRead =
              reason === 'unlisted'
                ? !inFlight.has(one) && needsRead(one, ids)
                : !named || named.includes(one)
            if (shouldRead) {
              read(one)
            }
          }
        }
      })
    }
    bots.set(key, watch)
  }
  const { uids } = watch
  const held = uids.get(uid) ?? []
  uids.set(uid, [...held, questionId])
  if (!held.includes(questionId)) {
    watch.read(uid)
  }
  const mine = watch
  return () => {
    const left = [...(uids.get(uid) ?? [])]
    left.splice(left.indexOf(questionId), 1)
    if (left.length > 0) {
      uids.set(uid, left)
      return
    }
    uids.delete(uid)
    if (uids.size === 0) {
      mine.stop()
      bots.delete(key)
    }
  }
}

export type MobileBotQuestionLive = MobileBotQuestionState & {
  /** The item was read, now or earlier. */
  read: boolean
  /** Only its first read is in, which says how things already were. */
  first: boolean
}

// The ticket identifies a published read without retaining its event history in each row.
function readStamp(read: Published | undefined): ReadStamp {
  return read === 'gone' ? read : (read?.ticket ?? null)
}

function makeQuestionSnapshot(key: string, questionId: string | undefined, initial: ReadStamp) {
  let current: { stamp: ReadStamp; live: MobileBotQuestionLive } | undefined
  return (): MobileBotQuestionLive => {
    const read = reads.get(key)
    const stamp = readStamp(read)
    if (current?.stamp === stamp) {
      return current.live
    }
    const state = mobileBotQuestionState(
      questionId,
      read ?? null,
      questionsByEvents,
      listeners.get(key)?.parsed
    )
    const first = stamp === null || initial === null || stamp === initial
    const live = reuseEqualJson<MobileBotQuestionLive>(current?.live, {
      ...state,
      read: stamp !== null,
      first
    })
    current = { stamp, live }
    return live
  }
}

export function useMobileBotQuestion({
  client,
  hostKey,
  botId,
  uid,
  questionId
}: {
  client: RpcClient | null
  hostKey: string
  botId: string | null
  uid: string
  /** Absent on a note from a host that names no question. */
  questionId: string | undefined
}): MobileBotQuestionLive {
  const key = readKey(hostKey, uid)
  const subscribe = useCallback(
    (listener: () => void) => {
      const own = listeners.get(key) ?? { rows: new Set<() => void>(), parsed: new WeakMap() }
      listeners.set(key, own)
      own.rows.add(listener)
      return () => {
        own.rows.delete(listener)
        if (own.rows.size === 0 && listeners.get(key) === own) {
          listeners.delete(key)
          const current = reads.get(key)
          if (current && current !== 'gone') {
            questionsByEvents.delete(current.events)
          }
        }
      }
    },
    [key]
  )
  // Animate only changes after the first read.
  const [firstRead, setFirstRead] = useState<ReadStamp>(() => readStamp(reads.get(key)))
  const snapshot = useMemo(
    () => makeQuestionSnapshot(key, questionId, firstRead),
    [key, questionId, firstRead]
  )
  const live = useSyncExternalStore(subscribe, snapshot, snapshot)
  const waits = live.kind === 'open'
  useEffect(() => {
    if (!client || !botId || !waits) {
      return
    }
    return watchQuestion(client, hostKey, botId, uid, questionId)
  }, [client, hostKey, botId, uid, questionId, waits])
  if (firstRead === null && live.read) {
    setFirstRead(readStamp(reads.get(key)))
  }
  return live
}

const NO_ANSWER_EVENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map()

/** Already-loaded answer event ids keyed by `${uid}\0${questionId}`; never fetches or infers unloaded items. */
export function useMobileBotQuestionAnswerEvents(
  hostKey: string,
  asks: readonly { uid: string; questionId: string }[]
): ReadonlyMap<string, ReadonlySet<string>> {
  const uidsKey = useMemo(
    () => (hostKey ? [...new Set(asks.map(({ uid }) => uid))].sort().join('\0') : ''),
    [asks, hostKey]
  )
  const keys = useMemo(
    () => (uidsKey ? uidsKey.split('\0').map((uid) => readKey(hostKey, uid)) : []),
    [hostKey, uidsKey]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      if (keys.length === 0) {
        return () => {}
      }
      for (const key of keys) {
        const own = listeners.get(key) ?? { rows: new Set<() => void>(), parsed: new WeakMap() }
        listeners.set(key, own)
        own.rows.add(listener)
      }
      return () => {
        for (const key of keys) {
          const own = listeners.get(key)
          if (!own) {
            continue
          }
          own.rows.delete(listener)
          if (own.rows.size === 0 && listeners.get(key) === own) {
            listeners.delete(key)
            const current = reads.get(key)
            if (current && current !== 'gone') {
              questionsByEvents.delete(current.events)
            }
          }
        }
      }
    },
    [keys]
  )
  const getSnapshot = useCallback(
    () =>
      keys.length === 0 ? '' : keys.map((key) => `${readStamp(reads.get(key)) ?? ''}`).join(','),
    [keys]
  )
  const stamp = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(() => {
    if (!hostKey || !stamp || asks.length === 0) {
      return NO_ANSWER_EVENTS
    }
    let result: Map<string, ReadonlySet<string>> | null = null
    for (const { uid, questionId } of asks) {
      const key = readKey(hostKey, uid)
      const read = reads.get(key)
      if (!read || read === 'gone') {
        continue
      }
      const state = mobileBotQuestionState(
        questionId,
        read,
        questionsByEvents,
        listeners.get(key)?.parsed
      )
      if (state.kind !== 'answered' || state.answers.length === 0) {
        continue
      }
      result ??= new Map()
      result.set(`${uid}\0${questionId}`, new Set(state.answers.map((answer) => answer.key)))
    }
    return result ?? NO_ANSWER_EVENTS
  }, [asks, hostKey, stamp])
}
