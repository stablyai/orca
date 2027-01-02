import { useCallback, useEffect, useState } from 'react'
import type { UnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'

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
  holds: UnconfirmedSendDeadlines<string>
) {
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
  // Held right now, read by the settle pass in the same effect where state has not caught up.
  const [held] = useState(() => new Set<string>())
  useEffect(
    () => () => {
      echoed.clear()
      held.clear()
    },
    [echoed, held]
  )
  const resolve = useCallback(
    (ids: Iterable<string>) => {
      const previous = latest.current
      let next: { ids: Map<string, string>; chats: Map<string, number> } | null = null
      for (const id of ids) {
        held.delete(id)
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
    [commit, held, latest]
  )
  const hold = useCallback(
    (id: string, fire: () => void) => {
      if (echoed.has(id)) {
        return
      }
      held.add(id)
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
    [commit, echoed, held, holds, latest, sessionKey]
  )
  const settle = useCallback(
    (ids: ReadonlySet<string>) => {
      for (const id of ids) {
        holds.cancel(id)
      }
      resolve(ids)
    },
    [holds, resolve]
  )
  /** The host recorded these before their replies came: a lost reply for one then holds nothing. */
  const noteEchoes = useCallback(
    (
      sends: readonly { clientMessageId: string; phase?: string }[],
      settled: ReadonlySet<string>
    ) => {
      for (const { clientMessageId: id, phase } of sends) {
        // Only a send still awaiting its first outcome, with no hold that a late row cancels.
        if (settled.has(id) && phase !== 'recorded' && !held.has(id)) {
          echoed.add(id)
          if (echoed.size > ECHOES_KEPT) {
            echoed.delete(echoed.values().next().value!)
          }
        }
      }
    },
    [echoed, held]
  )
  const replied = useCallback((id: string) => echoed.delete(id), [echoed])
  const hasChat = useCallback((chat: string) => latest.current.chats.has(chat), [latest])
  return {
    hold,
    settle,
    resolve,
    noteEchoes,
    replied,
    hasChat,
    unconfirmed: unresolved.chats.has(sessionKey)
  }
}
