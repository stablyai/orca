import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  COMPUTER_FIELDS,
  environmentOfComputer,
  readMovedChats,
  subscribeMovedChats
} from '@/runtime/native-chat/status/moved-chats'
import { readMovingWork, subscribeChatMoveRuns } from '@/runtime/native-chat/chat-move-runs'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { useThreadHistory } from './thread-history'
import type { SidebarThread } from './thread-record'

const chatOf = ({ saved, paneKey }: SidebarThread) =>
  saved?.chat ?? chatPaneKeySessionId(paneKey) ?? ''

/** A moved chat keeps one row, on the computer it went to. The copy it left shows only once that
 *  computer is not paired here; deleting the chat there must not bring the copy back. While a
 *  working chat moves, its row stays working: it stopped for the move, not for the person. */
export function useWithoutMovedCopies(history: ReturnType<typeof useThreadHistory>) {
  const { threads, doneThreads, closed } = history
  const subscribe = useCallback(
    (wake: () => void) =>
      subscribeMovedChats((sessionIds) => {
        const lists = [threads, doneThreads, closed.threads, closed.doneThreads]
        if (lists.some((rows) => rows.some((row) => sessionIds.has(chatOf(row))))) {
          wake()
        }
      }),
    [threads, doneThreads, closed]
  )
  const moved = useSyncExternalStore(subscribe, readMovedChats)
  const movingWork = useSyncExternalStore(subscribeChatMoveRuns, readMovingWork)
  const computers = useMemo(() => [...new Set(moved.computers.values())], [moved])
  const unpaired = useAppStoreFieldsWhen(
    computers.length > 0,
    COMPUTER_FIELDS,
    (state) => computers.filter((id) => environmentOfComputer(state, id) === null).join(' '),
    ''
  )
  const lists = useMemo(() => {
    if (moved.computers.size === 0 && movingWork.size === 0) {
      return null
    }
    const keep = (rows: SidebarThread[]) => {
      const kept = rows.filter((row) => {
        const computer = moved.computers.get(chatOf(row))
        return !computer || unpaired.includes(computer)
      })
      const shown = kept.length === rows.length ? rows : kept
      return shown.some((row) => movingWork.has(chatOf(row)))
        ? shown.map((row) =>
            movingWork.has(chatOf(row)) ? { ...row, currentAgentState: 'working' as const } : row
          )
        : shown
    }
    return {
      threads: keep(threads),
      doneThreads: keep(doneThreads),
      closed: { ...closed, threads: keep(closed.threads), doneThreads: keep(closed.doneThreads) }
    }
  }, [moved, movingWork, unpaired, threads, doneThreads, closed])
  return lists ? { ...history, ...lists } : history
}
