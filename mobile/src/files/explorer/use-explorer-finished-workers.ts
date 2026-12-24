import { useEffect, useMemo, useRef, useState } from 'react'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { botChatTreeCursor } from '../../../../src/shared/bots/bot-chat-tree-model'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { botChatTreeRead } from '../../bots/use-phone-bot-chat-tree'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** A hard stop for pathological totals; finishedTotal is trusted to be sane. */
const MAX_PAGES_PER_CHAT = 32

type Want = { chatId: string; cursorFrom: BotChatTreeWorker; total: number }

const wantKey = (want: Want): string =>
  `${want.chatId}:${want.total}:${want.cursorFrom.settledAt ?? want.cursorFrom.startedAt}:${want.cursorFrom.key}`

/** The workers past the chat tree's shown page, newest page first, without duplicates. */
function mergeWorkers(
  older: readonly BotChatTreeWorker[] | undefined,
  newer: readonly BotChatTreeWorker[]
): BotChatTreeWorker[] {
  const byKey = new Map<string, BotChatTreeWorker>()
  for (const worker of older ?? []) {
    byKey.set(worker.key, worker)
  }
  for (const worker of newer) {
    byKey.set(worker.key, worker)
  }
  return [...byKey.values()]
}

/** Workers past the chat tree's shown page, by chat id. The host caps each chat's `finished` for
 *  presentation, so the Files tab — which must offer every finished worker's workspace — pages
 *  the rest itself, exactly as the desktop's chat unfold does. */
export function useExplorerFinishedWorkers(
  client: RpcClient | null,
  connState: ConnectionState,
  botId: string,
  chats: readonly BotChatTreeChat[]
): ReadonlyMap<string, readonly BotChatTreeWorker[]> {
  const [pages, setPages] = useState<ReadonlyMap<string, readonly BotChatTreeWorker[]>>(new Map())
  // Finished runs and running ones are tracked apart: a run that was interrupted (the connection
  // changed, or the tree refreshed under it) must be free to run again.
  const completed = useRef(new Set<string>())
  const running = useRef(new Set<string>())

  const wanted = useMemo<Want[]>(() => {
    const list: Want[] = []
    for (const chat of chats) {
      const shown = chat.finished.length
      // A chat whose shown page already covers the total needs no paging. A chat showing nothing
      // has no cursor to page from; the host only pages after a shown worker.
      if (shown === 0 || shown >= chat.finishedTotal) {
        continue
      }
      const last = chat.finished[chat.finished.length - 1]
      if (!last) {
        continue
      }
      list.push({ chatId: chat.chatId, cursorFrom: last, total: chat.finishedTotal })
    }
    return list
  }, [chats])

  // The poll re-creates `chats` on every read, so the wanted list's identity is useless as a
  // dependency: its content signature is what decides whether a run is still needed.
  const signature = useMemo(() => wanted.map(wantKey).join('|'), [wanted])
  const latest = useRef(wanted)
  latest.current = wanted

  useEffect(() => {
    if (!client || connState !== 'connected' || signature === '') {
      return
    }
    const todo = latest.current.filter((want) => {
      const key = wantKey(want)
      return !completed.current.has(key) && !running.current.has(key)
    })
    if (todo.length === 0) {
      return
    }
    const keys = todo.map(wantKey)
    for (const key of keys) {
      running.current.add(key)
    }
    let stale = false
    void (async () => {
      const collected = new Map<string, readonly BotChatTreeWorker[]>()
      const settled = new Set<string>()
      for (const want of todo) {
        const key = wantKey(want)
        const acc: BotChatTreeWorker[] = []
        let after = botChatTreeCursor(want.cursorFrom)
        let paged = true
        try {
          for (let page = 0; page < MAX_PAGES_PER_CHAT; page += 1) {
            const reply = await botChatTreeRead.request(client, {
              botId,
              chatId: want.chatId,
              finishedAfter: after
            })
            const answer = readHostMethodReply(reply, botChatTreeRead.interpret)
            if (stale) {
              return
            }
            if (answer.kind !== 'answered') {
              // This chat's paging stops here; the pages it already produced are kept, and so are
              // the other chats' results. The chat stays un-settled, so a later run retries it.
              paged = false
              break
            }
            const chat = answer.value.chats.find((entry) => entry.chatId === want.chatId)
            if (!chat || chat.finished.length === 0) {
              break
            }
            acc.push(...chat.finished)
            if (chat.finished.length + acc.length >= want.total) {
              break
            }
            after = botChatTreeCursor(chat.finished[chat.finished.length - 1])
          }
        } catch {
          // A failed page keeps what earlier pages collected; the chat is not marked settled, so
          // a later run tries it again.
          paged = false
        }
        if (paged) {
          settled.add(key)
        }
        if (acc.length > 0) {
          collected.set(want.chatId, acc)
        }
      }
      if (!stale) {
        // The run is over: free its keys so a later run (a grown total, a retried failure) is not
        // filtered out by stale running-state.
        for (const key of keys) {
          running.current.delete(key)
        }
        for (const key of settled) {
          completed.current.add(key)
        }
        if (collected.size > 0) {
          setPages((current) => {
            const next = new Map(current)
            for (const [chatId, workers] of collected) {
              next.set(chatId, mergeWorkers(current.get(chatId), workers))
            }
            return next
          })
        }
      }
    })()
    return () => {
      stale = true
      // An interrupted run frees its signature, so the next attempt (a reconnect, or a refreshed
      // tree with the same shape) can page it again.
      for (const key of keys) {
        running.current.delete(key)
      }
    }
  }, [client, connState, botId, signature])

  return pages
}
