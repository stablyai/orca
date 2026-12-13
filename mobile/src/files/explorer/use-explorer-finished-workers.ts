import { useEffect, useMemo, useRef, useState } from 'react'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { botChatTreeCursor } from '../../../../src/shared/bots/bot-chat-tree-model'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { botChatTreeRead } from '../../bots/use-phone-bot-chat-tree'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** The chat tree's own page cap on shown finished workers; beyond it a page cursor is needed. */
const SHOWN_ASSUMED = 2
/** A hard stop for pathological totals; finishedTotal is trusted to be sane. */
const MAX_PAGES_PER_CHAT = 32

type Want = { chatId: string; cursorFrom: BotChatTreeWorker; total: number }

/** Workers past the chat tree's shown page, by chat id. The host caps each chat's `finished` at a
 *  couple of rows for presentation, so the Files tab — which must offer every finished worker's
 *  workspace — pages the rest itself, exactly as the desktop's chat unfold does. */
export function useExplorerFinishedWorkers(
  client: RpcClient | null,
  connState: ConnectionState,
  botId: string,
  chats: readonly BotChatTreeChat[]
): ReadonlyMap<string, readonly BotChatTreeWorker[]> {
  const [pages, setPages] = useState<ReadonlyMap<string, readonly BotChatTreeWorker[]>>(new Map())
  // One run per shape change: the poll re-creates `chats` each read, so identity is useless as a key.
  const runs = useRef(new Map<string, number>())

  const wanted = useMemo<Want[]>(() => {
    const list: Want[] = []
    for (const chat of chats) {
      const shown = chat.finished.length
      // A chat whose shown page already covers the total needs no paging. A chat showing nothing
      // has no cursor to page from; the host only pages after a shown worker.
      if (shown < SHOWN_ASSUMED || shown >= chat.finishedTotal) {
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

  const signature = useMemo(
    () =>
      wanted
        .map(
          (want) =>
            `${want.chatId}:${want.total}:${want.cursorFrom.settledAt ?? want.cursorFrom.startedAt}:${want.cursorFrom.key}`
        )
        .join('|'),
    [wanted]
  )

  useEffect(() => {
    if (!client || connState !== 'connected' || wanted.length === 0) {
      return
    }
    if (runs.current.get(signature) !== undefined) {
      return
    }
    runs.current.set(signature, runs.current.size + 1)
    let stale = false
    void (async () => {
      const collected = new Map<string, readonly BotChatTreeWorker[]>()
      for (const want of wanted) {
        const acc: BotChatTreeWorker[] = []
        let after = botChatTreeCursor(want.cursorFrom)
        try {
          for (let page = 0; page < MAX_PAGES_PER_CHAT; page += 1) {
            const reply = await botChatTreeRead.request(client, {
              botId,
              chatId: want.chatId,
              finishedAfter: after
            })
            const answer = readHostMethodReply(reply, botChatTreeRead.interpret)
            if (answer.kind !== 'answered' || stale) {
              return
            }
            const chat = answer.value.chats.find((entry) => entry.chatId === want.chatId)
            if (!chat || chat.finished.length === 0) {
              break
            }
            acc.push(...chat.finished)
            if (SHOWN_ASSUMED + acc.length >= want.total) {
              break
            }
            after = botChatTreeCursor(chat.finished[chat.finished.length - 1])
          }
        } catch {
          // A failed page keeps what earlier pages collected; the next shape change retries.
        }
        if (acc.length > 0) {
          collected.set(want.chatId, acc)
        }
      }
      if (!stale && collected.size > 0) {
        setPages((current) => new Map([...current, ...collected]))
      }
    })()
    return () => {
      stale = true
    }
  }, [client, connState, botId, signature, wanted])

  return pages
}
