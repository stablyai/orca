import { useCallback, useEffect, useState, useLayoutEffect } from 'react'
import { createUnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'
import {
  mobileNativeChatInFlightSendIds,
  releaseMobileNativeChatInFlightSends
} from './mobile-native-chat-in-flight-sends'

type Unresolved = {
  /** Each unresolved send's chat. */
  ids: ReadonlyMap<string, string>
  /** How many each chat has, so a render asks one lookup rather than scanning every send. */
  chats: ReadonlyMap<string, number>
}

/** Early echoes kept for a lost reply that may still ask, oldest let go first. */
const ECHOES_KEPT = 64

function count(chats: Map<string, number>, chat: string, by: 1 | -1): void {
  const next = (chats.get(chat) ?? 0) + by
  if (next > 0) {
    chats.set(chat, next)
  } else {
    chats.delete(chat)
  }
}

/** Held sends whose outcome is unknown, by chat, until the host records them or they are handed back. */
export function useMobileUnresolvedSends(
  sessionKey: string,
  draftKey: string | null,
  sessionId: string | null,
  connected: boolean
) {
  const owner = JSON.stringify([draftKey, sessionId, sessionKey])
  const token = useCallback((id: string) => JSON.stringify([owner, id]), [owner])
  const [holds] = useState(createUnconfirmedSendDeadlines<string>)
  const [waiting] = useState(
    () =>
      new Map<
        string,
        { owner: string; id: string; draftKey: string | null; sessionId: string | null }
      >()
  )
  const [asking] = useState(
    () =>
      new Map<
        string,
        { owner: string; id: string; draftKey: string | null; sessionId: string | null }
      >()
  )
  useLayoutEffect(() => holds.setConnected(connected), [holds, connected])
  const inFlightIds = useCallback(
    (ids: ReadonlySet<string>) => mobileNativeChatInFlightSendIds(draftKey, sessionId, ids),
    [draftKey, sessionId]
  )
  const heldIds = useCallback(() => {
    const ids = new Set<string>()
    for (const entry of waiting.values()) {
      if (entry.owner === owner) {
        ids.add(entry.id)
      }
    }
    for (const entry of asking.values()) {
      if (entry.owner === owner) {
        ids.add(entry.id)
      }
    }
    return [...ids]
  }, [asking, owner, waiting])
  const [unresolved, setUnresolved] = useState<Unresolved>(() => ({
    ids: new Map(),
    chats: new Map()
  }))
  // Only these callbacks write the state, so each next state is built here from the last one.
  const [latest] = useState(() => ({ current: unresolved }))
  const commit = useCallback(
    (next: Unresolved) => {
      latest.current = next
      setUnresolved(next)
    },
    [latest]
  )
  // Sends the host recorded while their reply was still out: a lost reply then has nothing to wait on.
  // Kept, not consumed, so each caller handling the same lost reply finds it.
  const [echoed] = useState(() => new Set<string>())
  useEffect(
    () => () => {
      echoed.clear()
      const entries = [
        ...holds.keys().flatMap((key) => {
          const entry = waiting.get(key)
          return entry ? [entry] : []
        }),
        ...asking.values()
      ]
      const pending = entries.flatMap((entry) =>
        mobileNativeChatInFlightSendIds(entry.draftKey, entry.sessionId, new Set([entry.id]))
      )
      holds.clear()
      waiting.clear()
      asking.clear()
      releaseMobileNativeChatInFlightSends(pending)
    },
    [asking, echoed, holds, waiting]
  )
  const ask = useCallback(
    (raw: string) => {
      asking.set(token(raw), { owner, id: raw, draftKey, sessionId })
    },
    [asking, draftKey, owner, sessionId, token]
  )
  const finishAsk = useCallback((raw: string) => asking.delete(token(raw)), [asking, token])
  const resolve = useCallback(
    (ids: Iterable<string>) => {
      const previous = latest.current
      let next: { ids: Map<string, string>; chats: Map<string, number> } | null = null
      for (const raw of ids) {
        const id = token(raw)
        waiting.delete(id)
        const chat = previous.ids.get(id)
        if (chat !== undefined) {
          next ??= { ids: new Map(previous.ids), chats: new Map(previous.chats) }
          next.ids.delete(id)
          count(next.chats, chat, -1)
        }
      }
      if (next) {
        commit(next)
      }
    },
    [commit, waiting, token, latest]
  )
  const hold = useCallback(
    (raw: string, fire: () => void) => {
      const id = token(raw)
      if (echoed.has(id)) {
        return
      }
      waiting.set(id, { owner, id: raw, draftKey, sessionId })
      const previous = latest.current
      const prior = previous.ids.get(id)
      if (prior !== sessionKey) {
        const chats = new Map(previous.chats)
        if (prior !== undefined) {
          count(chats, prior, -1)
        }
        count(chats, sessionKey, 1)
        commit({ ids: new Map(previous.ids).set(id, sessionKey), chats })
      }
      holds.hold(id, fire)
    },
    [commit, echoed, waiting, holds, latest, sessionKey, owner, token, draftKey, sessionId]
  )
  const settle = useCallback(
    (ids: ReadonlySet<string>) => {
      for (const id of ids) {
        holds.cancel(token(id))
      }
      resolve(ids)
    },
    [holds, resolve, token]
  )
  /** The host recorded these before their replies came: a lost reply for one then holds nothing. */
  const noteEchoes = useCallback(
    (
      sends: readonly { clientMessageId: string; phase?: string }[],
      settled: ReadonlySet<string>
    ) => {
      for (const { clientMessageId: id, phase } of sends) {
        // Only a send still awaiting its first outcome, with no hold that a late row cancels.
        if (settled.has(id) && phase !== 'recorded' && !waiting.has(token(id))) {
          echoed.add(token(id))
          if (echoed.size > ECHOES_KEPT) {
            echoed.delete(echoed.values().next().value!)
          }
        }
      }
    },
    [echoed, waiting, token]
  )
  const replied = useCallback((id: string) => echoed.delete(token(id)), [echoed, token])
  const hasChat = useCallback((chat: string) => latest.current.chats.has(chat), [latest])
  return {
    ask,
    finishAsk,
    hold,
    heldIds,
    inFlightIds,
    settle,
    resolve,
    noteEchoes,
    replied,
    hasChat,
    unconfirmed: unresolved.chats.has(sessionKey)
  }
}
