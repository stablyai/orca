import { useEffect, useRef } from 'react'
import type { SavedThread } from './thread-record'

function openPaneIds(records: ReadonlyMap<string, SavedThread>): Set<string> {
  const panes = new Set<string>()
  for (const [pane, record] of records) {
    panes.add(pane)
    panes.add(record.pane)
  }
  return panes
}

/** A launch placeholder retires when the pane reports its session and never has a closed record. */
function isLaunchPlaceholder(key: string): boolean {
  try {
    const parts: unknown = JSON.parse(key)
    return Array.isArray(parts) && typeof parts[4] === 'string' && parts[4].startsWith('launch-')
  } catch {
    return false
  }
}

type OpenThreads = {
  visible: ReadonlySet<string>
  records: ReadonlyMap<string, SavedThread>
}

type ClosedRecords = { values(): Iterable<SavedThread> }

/** Move threads to Done when the tab that held them closes, while the setting is on. */
export function useAutoDoneClosedThreads(
  enabled: boolean,
  opened: OpenThreads,
  closedRecords: ClosedRecords,
  ready: boolean,
  moveToDone: (record: SavedThread) => Promise<unknown>
): void {
  const previouslyVisible = useRef<ReadonlySet<string>>(new Set())
  const waiting = useRef<Set<string>>(new Set())
  useEffect(() => {
    const visible = opened.visible
    const previous = previouslyVisible.current
    previouslyVisible.current = visible
    if (!enabled) {
      waiting.current = new Set()
      return
    }
    const pending = waiting.current
    for (const key of visible) {
      pending.delete(key)
    }
    for (const key of previous) {
      if (!visible.has(key)) {
        pending.add(key)
      }
    }
    if (!ready || pending.size === 0) {
      return
    }
    const openPanes = openPaneIds(opened.records)
    const closed = new Map<string, SavedThread>()
    for (const record of closedRecords.values()) {
      if (pending.has(record.key)) {
        closed.set(record.key, record)
      }
    }
    for (const key of pending) {
      const record = closed.get(key)
      if (!record) {
        if (isLaunchPlaceholder(key)) {
          pending.delete(key)
        }
        continue
      }
      pending.delete(key)
      // A live pane can report a new session while its old record looks closed.
      if (record.done || record.archived || record.pendingClose || openPanes.has(record.pane)) {
        continue
      }
      void moveToDone(record).catch((error) => {
        console.warn('Could not move thread to Done', error)
      })
    }
  }, [opened, closedRecords, enabled, ready, moveToDone])
}
