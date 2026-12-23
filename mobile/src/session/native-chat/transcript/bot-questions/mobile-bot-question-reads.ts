// The items behind a chat's open questions, read once and kept while the app runs, so a question that
// was answered draws as answered the moment its row comes back. One watch per bot, however many rows.
import { AppState } from 'react-native'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { mergeBotItemEvents } from '../../../../../../src/shared/bots/bot-item-merge'
import type { BotItemShowRead } from '../../../../../../src/shared/bots/bot-item-schema'
import { startHostBotRefresh } from '../../../../bots/host-bot-refresh'
import { readBotItem } from '../../../../bots/items/bot-item-operations'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  mobileBotQuestionState,
  type MobileBotQuestionRead,
  type MobileBotQuestionState
} from './mobile-bot-question-state'

const MAX_READS = 200
/** `gone`: the host no longer has the item. */
type Read = MobileBotQuestionRead | 'gone'
const reads = new Map<string, Read>()
const listeners = new Map<string, Set<() => void>>()
const readKey = (hostKey: string, uid: string): string => `${hostKey}\0${uid}`

function publish(key: string, read: Read): void {
  reads.delete(key)
  reads.set(key, read)
  if (reads.size > MAX_READS) {
    const oldest = reads.keys().next().value
    if (oldest !== undefined) {
      reads.delete(oldest)
    }
  }
  listeners.get(key)?.forEach((listener) => listener())
}

/** Raised per read, so a slow one never undoes a newer one. */
let asked = 0
const landed = new Map<string, number>()

/** Older pages read for one question before it is taken as gone from the item's history. */
const MAX_EARLIER_PAGES = 10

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
  const page = await readBotItem(client, uid, { newest: true })
  if (page.kind !== 'read' && !page.notFound) {
    return null
  }
  const read =
    page.kind === 'read'
      ? await backToQuestions(client, uid, questionIds, joined(reads.get(key), page.value))
      : ('gone' as const)
  if (ticket > (landed.get(key) ?? 0)) {
    landed.set(key, ticket)
    publish(key, read)
  }
  return read
}

/** The new page after what was read before, when the two meet. */
function joined(before: Read | undefined, page: BotItemShowRead): MobileBotQuestionRead {
  const known = before === undefined || before === 'gone' ? [] : before.events
  const first = page.events[0]?.id
  return first !== undefined && known.some((event) => event.id === first)
    ? {
        item: page.item,
        events: mergeBotItemEvents(known, page.events),
        earlier: before === undefined || before === 'gone' ? null : before.earlier
      }
    : { item: page.item, events: page.events, earlier: page.earlierCursor ?? null }
}

/** Whether one of the questions can be on a page not read yet. */
function lacksQuestion(
  read: MobileBotQuestionRead,
  questionIds: readonly (string | undefined)[]
): boolean {
  return (
    read.earlier !== null &&
    questionIds.some((id) => id !== undefined && !read.events.some((event) => event.id === id))
  )
}

async function backToQuestions(
  client: RpcClient,
  uid: string,
  questionIds: readonly (string | undefined)[],
  read: MobileBotQuestionRead
): Promise<MobileBotQuestionRead> {
  const back = { ...read }
  for (let pages = 0; lacksQuestion(back, questionIds); pages += 1) {
    if (pages === MAX_EARLIER_PAGES) {
      // A question the item still waits on stays open whatever is read: the host names it.
      return { ...back, earlier: null }
    }
    const before = back.earlier
    if (before === null) {
      break
    }
    const page = await readBotItem(client, uid, { newest: true, before })
    if (page.kind !== 'read') {
      break
    }
    back.events = mergeBotItemEvents(page.value.events, back.events)
    back.earlier = page.value.earlierCursor ?? null
  }
  return back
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
    const uids: Watch['uids'] = new Map()
    const read = (one: string): void =>
      void rereadMobileBotQuestion(client, hostKey, one, uids.get(one) ?? []).catch(() => null)
    watch = {
      uids,
      read,
      stop: startHostBotRefresh({
        client,
        appState: AppState,
        // An older page that failed is read again, as a failed read is.
        listed: () =>
          [...uids].every(([one, ids]) => {
            const read = reads.get(readKey(hostKey, one))
            return read !== undefined && (read === 'gone' || !lacksQuestion(read, ids))
          }),
        interest: () => ({ botId, kinds: ['items'] }),
        refresh: (changed) => {
          const named = changed?.itemUids?.[botId]
          for (const one of uids.keys()) {
            if (!named || named.includes(one)) {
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
      const own = listeners.get(key) ?? new Set()
      listeners.set(key, own)
      own.add(listener)
      return () => {
        own.delete(listener)
        if (own.size === 0 && listeners.get(key) === own) {
          listeners.delete(key)
        }
      }
    },
    [key]
  )
  const snapshot = useCallback(() => reads.get(key) ?? null, [key])
  const read = useSyncExternalStore(subscribe, snapshot, snapshot)
  const state = useMemo(() => mobileBotQuestionState(questionId, read), [questionId, read])
  const waits = state.kind === 'open'
  useEffect(() => {
    if (!client || !botId || !waits) {
      return
    }
    return watchQuestion(client, hostKey, botId, uid, questionId)
  }, [client, hostKey, botId, uid, questionId, waits])
  // Motion is for what changes in front of you, not for what the first read says.
  const [firstRead, setFirstRead] = useState(read)
  if (firstRead === null && read !== null) {
    setFirstRead(read)
  }
  const first = read === null || read === firstRead
  return useMemo(() => ({ ...state, read: read !== null, first }), [state, read, first])
}
