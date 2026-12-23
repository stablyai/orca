// The items behind a chat's open questions, read once and kept while the app runs, so a question that
// was answered draws as answered the moment its row comes back. One watch per bot, however many rows.
import { AppState } from 'react-native'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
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

export async function rereadMobileBotQuestion(
  client: RpcClient,
  hostKey: string,
  uid: string
): Promise<Read | null> {
  const ticket = ++asked
  const page = await readBotItem(client, uid, { newest: true })
  if (page.kind !== 'read' && !page.notFound) {
    return null
  }
  const key = readKey(hostKey, uid)
  const read =
    page.kind === 'read' ? { item: page.value.item, events: page.value.events } : ('gone' as const)
  if (ticket > (landed.get(key) ?? 0)) {
    landed.set(key, ticket)
    publish(key, read)
  }
  return read
}

type Watch = { uids: Map<string, number>; read: (uid: string) => void; stop: () => void }
const watches = new WeakMap<RpcClient, Map<string, Watch>>()

function watchQuestion(client: RpcClient, hostKey: string, botId: string, uid: string): () => void {
  let bots = watches.get(client)
  if (!bots) {
    bots = new Map()
    watches.set(client, bots)
  }
  const key = `${hostKey}\0${botId}`
  let watch = bots.get(key)
  if (!watch) {
    const uids = new Map<string, number>()
    const read = (one: string): void =>
      void rereadMobileBotQuestion(client, hostKey, one).catch(() => null)
    watch = {
      uids,
      read,
      stop: startHostBotRefresh({
        client,
        appState: AppState,
        listed: () => [...uids.keys()].every((one) => reads.has(readKey(hostKey, one))),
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
  const held = uids.get(uid) ?? 0
  uids.set(uid, held + 1)
  if (held === 0) {
    watch.read(uid)
  }
  const mine = watch
  return () => {
    const left = (uids.get(uid) ?? 1) - 1
    if (left > 0) {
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
    return watchQuestion(client, hostKey, botId, uid)
  }, [client, hostKey, botId, uid, waits])
  // Motion is for what changes in front of you, not for what the first read says.
  const [firstRead, setFirstRead] = useState(read)
  if (firstRead === null && read !== null) {
    setFirstRead(read)
  }
  const first = read === null || read === firstRead
  return useMemo(() => ({ ...state, read: read !== null, first }), [state, read, first])
}
