import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { useThreadHistory } from '../thread-history'
import type { SidebarThread } from '../thread-record'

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
      const pane = record && before.get(record.key)
      // A host that reconnects brings back the same pane; that is not the user opening it.
      if (record?.done && pane && (pane !== record.pane || isInFront(thread))) {
        restore(thread.paneKey)
      }
    }
  })
  const byRecord = useMemo(
    () =>
      settled
        ? new Map(closedThreads.flatMap(({ saved }) => (saved ? [[saved.key, saved.pane]] : [])))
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

function isInFront(thread: SidebarThread): boolean {
  const front = selectFrontTab(useAppStore.getState())
  return front?.contentType === 'agent-session'
    ? chatPaneKey(front.entityId) === thread.paneKey
    : front?.entityId === thread.tab.id
}
