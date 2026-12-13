import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bot } from '../../../../../../shared/bot-types'
import type {
  BotChatTreeChat,
  BotChatTreeRead,
  BotChatTreeWorker
} from '../../../../../../shared/bots/bot-chat-tree'
import { botChatTreeCursor } from '../../../../../../shared/bots/bot-chat-tree-model'
import { callBotRpc } from '@/lib/bot-hosts'

/** The chat tree's own page cap on shown finished workers; beyond it a page cursor is needed. */
const SHOWN_ASSUMED = 2
/** A hard stop for pathological totals; finishedTotal is trusted to be sane. */
const MAX_PAGES_PER_CHAT = 32

type Want = { chatId: string; cursorFrom: BotChatTreeWorker; total: number }

/** Workers past the chat tree's shown page, by chat id. The host caps each chat's `finished` at a
 *  couple of rows for presentation, so the Files picker — which must offer every finished worker's
 *  workspace — pages the rest itself, exactly as the chat panel's unfold does. */
export function useExplorerFinishedWorkers(
  bot: Bot | null,
  chats: readonly BotChatTreeChat[]
): ReadonlyMap<string, readonly BotChatTreeWorker[]> {
  const [pages, setPages] = useState<ReadonlyMap<string, readonly BotChatTreeWorker[]>>(new Map())
  // One run per shape change: the poll re-creates `chats` each read, so identity is useless as a key.
  const runs = useRef(new Map<string, number>())

  const wanted = useMemo<Want[]>(() => {
    if (!bot) {
      return []
    }
    const list: Want[] = []
    for (const chat of chats) {
      const shown = chat.finished.length
      // A chat whose shown page already covers the total needs no paging. A chat showing nothing
      // has no cursor to page from; the host only pages after a shown worker.
      if (shown < SHOWN_ASSUMED || shown >= chat.finishedTotal) {
        continue
      }
      const last = chat.finished.at(-1)
      if (!last) {
        continue
      }
      list.push({ chatId: chat.chatId, cursorFrom: last, total: chat.finishedTotal })
    }
    return list
  }, [bot, chats])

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
    if (!bot || wanted.length === 0) {
      return
    }
    if (runs.current.get(signature) !== undefined) {
      return
    }
    runs.current.set(signature, runs.current.size + 1)
    const { hostId, id: botId } = bot
    let stale = false
    void (async () => {
      const collected = new Map<string, readonly BotChatTreeWorker[]>()
      for (const want of wanted) {
        const acc: BotChatTreeWorker[] = []
        let after = botChatTreeCursor(want.cursorFrom)
        try {
          for (let page = 0; page < MAX_PAGES_PER_CHAT; page += 1) {
            const answer = await callBotRpc<BotChatTreeRead>({ hostId }, 'bots.chatTree', {
              botId,
              chatId: want.chatId,
              finishedAfter: after
            })
            const chat = answer.chats.find((entry) => entry.chatId === want.chatId)
            if (!chat || chat.finished.length === 0 || stale) {
              break
            }
            acc.push(...chat.finished)
            if (SHOWN_ASSUMED + acc.length >= want.total) {
              break
            }
            const lastOnPage = chat.finished.at(-1)
            if (!lastOnPage) {
              break
            }
            after = botChatTreeCursor(lastOnPage)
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
  }, [bot, signature, wanted])

  return pages
}
