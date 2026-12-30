import { useMemo, useSyncExternalStore } from 'react'
import { readMovedChats, subscribeMovedChats } from '@/runtime/native-chat/status/moved-chats'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { useThreadHistory } from './thread-history'
import type { SidebarThread } from './thread-record'

const chatOf = ({ saved, paneKey }: SidebarThread) => saved?.chat ?? chatPaneKeySessionId(paneKey)

/** A moved chat keeps one row: the copy it left hides while the chat it goes on as is listed. */
export function useWithoutMovedCopies(history: ReturnType<typeof useThreadHistory>) {
  const moved = useSyncExternalStore(subscribeMovedChats, readMovedChats)
  const { threads, doneThreads, closed } = history
  const lists = useMemo(() => {
    if (moved.size === 0) {
      return null
    }
    const listed = new Set(
      [threads, doneThreads, closed.threads, closed.doneThreads].flatMap((rows) => rows.map(chatOf))
    )
    const goesOnListed = (row: SidebarThread) => {
      const seen = new Set<string>()
      let chat = moved.get(chatOf(row) ?? '')
      while (chat && !seen.has(chat)) {
        if (listed.has(chat)) {
          return true
        }
        seen.add(chat)
        chat = moved.get(chat)
      }
      return false
    }
    const keep = (rows: SidebarThread[]) => rows.filter((row) => !goesOnListed(row))
    return {
      threads: keep(threads),
      doneThreads: keep(doneThreads),
      closed: { ...closed, threads: keep(closed.threads), doneThreads: keep(closed.doneThreads) }
    }
  }, [moved, threads, doneThreads, closed])
  return lists ? { ...history, ...lists } : history
}
