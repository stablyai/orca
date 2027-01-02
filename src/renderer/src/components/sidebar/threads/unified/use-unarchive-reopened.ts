import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { useThreadHistory } from '../thread-history'
import { routelessKey, type SidebarThread } from '../thread-record'
import { placeholderTabId } from './thread-archive-rule'

/** An archived thread opened from Session History or search leaves Archived, as one opened here does. */
export function useUnarchiveReopened(
  { closed, doneThreads, records }: ReturnType<typeof useThreadHistory>,
  settled: boolean,
  restore: (paneKey: string) => void
): void {
  const closedThreads = closed.doneThreads
  const closedPanes = useRef<ReadonlyMap<string, string> | null>(null)
  const restoreReopened = useEffectEvent((before: ReadonlyMap<string, string>) => {
    for (const thread of doneThreads) {
      const record = records.get(thread.paneKey)
      const pane = record && before.get(routelessKey(record))
      // A terminal back in its own pane was not opened by the user; a reopened chat keeps its pane key.
      const moved = pane && pane !== record.pane && placeholderTabId(pane) !== thread.tab.id
      if (record?.done && pane && (moved || isChatInFront(thread))) {
        restore(thread.paneKey)
      }
    }
  })
  const byRecord = useMemo(
    () =>
      settled
        ? new Map(
            closedThreads.flatMap(({ saved }) => (saved ? [[routelessKey(saved), saved.pane]] : []))
          )
        : null,
    [settled, closedThreads]
  )
  useEffect(() => {
    const before = closedPanes.current
    closedPanes.current = byRecord
    if (before && settled) {
      restoreReopened(before)
    }
  }, [settled, byRecord, doneThreads])
}

function isChatInFront(thread: SidebarThread): boolean {
  const front = selectFrontTab(useAppStore.getState())
  return front?.contentType === 'agent-session' && chatPaneKey(front.entityId) === thread.paneKey
}
