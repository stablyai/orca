import { useEffect, useRef } from 'react'
import type { SavedThread } from './thread-record'

/** Threads that were open before this render and are now closed and still waiting to be moved. */
export function newlyClosedThreads(
  previous: ReadonlySet<string>,
  visible: ReadonlySet<string>,
  records: ReadonlyMap<string, SavedThread>
): SavedThread[] {
  const lost = new Set<string>()
  for (const key of previous) {
    if (!visible.has(key)) {
      lost.add(key)
    }
  }
  if (lost.size === 0) {
    return []
  }
  const rows: SavedThread[] = []
  for (const record of records.values()) {
    if (lost.has(record.key) && !record.done && !record.archived && !record.pendingClose) {
      rows.push(record)
    }
  }
  return rows
}

/** Move threads to Done when the tab that held them closes, while the setting is on. */
export function useAutoDoneClosedThreads(
  enabled: boolean,
  visible: ReadonlySet<string>,
  records: ReadonlyMap<string, SavedThread>,
  ready: boolean,
  choose: (record: SavedThread, done: boolean) => Promise<unknown>
): void {
  const previouslyVisible = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const previous = previouslyVisible.current
    previouslyVisible.current = visible
    if (!enabled || !ready) {
      return
    }
    for (const record of newlyClosedThreads(previous, visible, records)) {
      void choose(record, true).catch((error) => {
        console.warn('Could not move thread to Done', error)
      })
    }
  }, [visible, records, enabled, ready, choose])
}
