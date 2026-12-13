import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bot } from '../../../../../../shared/bot-types'
import type {
  BotChatTreeChat,
  BotChatTreeRead,
  BotChatTreeWorker
} from '../../../../../../shared/bots/bot-chat-tree'
import { botChatTreeCursor } from '../../../../../../shared/bots/bot-chat-tree-model'
import { callBotRpc } from '@/lib/bot-hosts'

/** A hard stop for pathological totals; finishedTotal is trusted to be sane. */
const MAX_PAGES_PER_CHAT = 32
/** A failed read is retried after this pause, so a failing host is not hammered. */
const RETRY_AFTER_MS = 30_000

type Want = { chatId: string; cursorFrom: BotChatTreeWorker; total: number; shown: number }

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
  // Shapes whose last run hit a failure; they are retried after a pause instead of never.
  const failures = useRef(new Set<string>())

  const wanted = useMemo<Want[]>(() => {
    if (!bot) {
      return []
    }
    const list: Want[] = []
    for (const chat of chats) {
      const shown = chat.finished.length
      // A chat whose shown page already covers the total needs no paging. A chat showing nothing
      // has no cursor to page from; the host only pages after a shown worker.
      if (shown === 0 || shown >= chat.finishedTotal) {
        continue
      }
      const last = chat.finished.at(-1)
      if (!last) {
        continue
      }
      list.push({ chatId: chat.chatId, cursorFrom: last, total: chat.finishedTotal, shown })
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
    const lastAttempt = runs.current.get(signature)
    if (lastAttempt !== undefined) {
      // A shape already read stays read; a failed one waits out its pause, then retries.
      if (!failures.current.has(signature) || Date.now() - lastAttempt < RETRY_AFTER_MS) {
        return
      }
    }
    runs.current.set(signature, Date.now())
    const { hostId, id: botId } = bot
    let stale = false
    void (async () => {
      const collected = new Map<string, readonly BotChatTreeWorker[]>()
      let failed = false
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
            if (want.shown + acc.length >= want.total) {
              break
            }
            const lastOnPage = chat.finished.at(-1)
            if (!lastOnPage) {
              break
            }
            after = botChatTreeCursor(lastOnPage)
          }
        } catch {
          // A failed page keeps what earlier pages collected; this shape is retried after a pause.
          failed = true
        }
        if (acc.length > 0) {
          collected.set(want.chatId, acc)
        }
      }
      if (failed) {
        failures.current.add(signature)
      } else {
        failures.current.delete(signature)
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
