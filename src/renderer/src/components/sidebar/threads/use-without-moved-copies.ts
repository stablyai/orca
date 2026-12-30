import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  COMPUTER_FIELDS,
  environmentOfComputer,
  readMovedChats,
  subscribeMovedChats
} from '@/runtime/native-chat/status/moved-chats'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { useThreadHistory } from './thread-history'
import { settledThreadKey } from './thread-keys'
import type { SidebarThread } from './thread-record'

const NO_TERMINAL = { agent: '', provider: null, pane: '' }

const chatOf = ({ saved, paneKey }: SidebarThread) =>
  saved?.chat ?? chatPaneKeySessionId(paneKey) ?? ''

/** A moved chat keeps one row, on the computer it went to. The copy it left shows only once that
 *  computer is not paired here; deleting the chat there must not bring the copy back. */
export function useWithoutMovedCopies(history: ReturnType<typeof useThreadHistory>) {
  const { threads, doneThreads, closed, listed } = history
  const closedRecords = closed.records
  const subscribe = useCallback(
    (wake: () => void) =>
      subscribeMovedChats((moved) => {
        const has = (row: (typeof moved)[number]) =>
          listed(chatPaneKey(row.chat)) ||
          closedRecords.get(`history:${settledThreadKey({ ...row, ...NO_TERMINAL })}`)
        if (moved.some(has)) {
          wake()
        }
      }),
    [listed, closedRecords]
  )
  const { installations, computerOf } = useSyncExternalStore(subscribe, readMovedChats)
  const unpaired = useAppStoreFieldsWhen(
    installations.length > 0,
    COMPUTER_FIELDS,
    (state) => installations.filter((id) => environmentOfComputer(state, id) === null).join(' '),
    ''
  )
  const lists = useMemo(() => {
    if (installations.length === 0) {
      return null
    }
    const keep = (rows: SidebarThread[]) => {
      const kept = rows.filter((row) => {
        const computer = computerOf(chatOf(row))
        return !computer || unpaired.includes(computer)
      })
      return kept.length === rows.length ? rows : kept
    }
    return {
      threads: keep(threads),
      doneThreads: keep(doneThreads),
      closed: { ...closed, threads: keep(closed.threads), doneThreads: keep(closed.doneThreads) }
    }
  }, [installations, computerOf, unpaired, threads, doneThreads, closed])
  return lists ? { ...history, ...lists } : history
}
