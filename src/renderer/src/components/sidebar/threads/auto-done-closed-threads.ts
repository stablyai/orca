import { useEffect, useRef, useState } from 'react'
import { choiceRevision } from './snooze/snooze-history'
import type { SavedThread } from './thread-record'

const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 2000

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

type Attempt = {
  count: number
  revision: number
  retryOnTick?: number
}

/** Move threads to Done when the tab that held them closes, while the setting is on. */
export function useAutoDoneClosedThreads(
  enabled: boolean,
  opened: OpenThreads,
  closedRecords: ClosedRecords,
  ready: boolean,
  saving: ReadonlySet<string>,
  moveToDone: (record: SavedThread) => Promise<boolean>
): void {
  const previouslyVisible = useRef<ReadonlySet<string>>(new Set())
  const waiting = useRef<Set<string>>(new Set())
  const attempts = useRef<Map<string, Attempt>>(new Map())
  const retryTimer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  const moveToDoneRef = useRef(moveToDone)
  const [retryTick, setRetryTick] = useState(0)
  useEffect(() => {
    moveToDoneRef.current = moveToDone
  })
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- the cleanup below clears the one retry timer retryLater re-arms.
  useEffect(() => {
    const visible = opened.visible
    const previous = previouslyVisible.current
    previouslyVisible.current = visible
    if (!enabled) {
      waiting.current = new Set()
      attempts.current = new Map()
      return
    }
    const pending = waiting.current
    const tracked = attempts.current
    for (const key of visible) {
      pending.delete(key)
      tracked.delete(key)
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
    const retryLater = () => {
      if (!mounted.current || retryTimer.current !== undefined) {
        return
      }
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = undefined
        setRetryTick((tick) => tick + 1)
      }, RETRY_DELAY_MS)
    }
    const retryOrStop = (key: string, attempt: Attempt | undefined) => {
      if (!attempt || attempt.count >= MAX_ATTEMPTS) {
        pending.delete(key)
        tracked.delete(key)
        return
      }
      if (!visible.has(key)) {
        pending.add(key)
      }
      attempt.retryOnTick = retryTick + 1
      retryLater()
    }
    for (const key of pending) {
      const record = closed.get(key)
      if (!record) {
        if (isLaunchPlaceholder(key)) {
          pending.delete(key)
          tracked.delete(key)
        }
        continue
      }
      // A live pane can report a new session while its old record looks closed.
      if (record.done || record.archived || record.pendingClose || openPanes.has(record.pane)) {
        pending.delete(key)
        tracked.delete(key)
        continue
      }
      if (saving.has(record.key)) {
        continue
      }
      const revision = choiceRevision(record)
      const prior = tracked.get(key)
      if (prior && prior.revision !== revision) {
        pending.delete(key)
        tracked.delete(key)
        continue
      }
      if (prior && prior.retryOnTick !== undefined && retryTick < prior.retryOnTick) {
        retryLater()
        continue
      }
      if (prior && prior.count >= MAX_ATTEMPTS) {
        pending.delete(key)
        tracked.delete(key)
        continue
      }
      const attempt: Attempt = { count: (prior?.count ?? 0) + 1, revision }
      tracked.set(key, attempt)
      pending.delete(key)
      void moveToDoneRef
        .current(record)
        .then((accepted) => {
          if (accepted) {
            pending.delete(key)
            tracked.delete(key)
            return
          }
          retryOrStop(key, tracked.get(key))
        })
        .catch((error) => {
          console.warn('Could not move thread to Done', error)
          retryOrStop(key, tracked.get(key))
        })
    }
    return () => {
      if (retryTimer.current !== undefined) {
        window.clearTimeout(retryTimer.current)
        retryTimer.current = undefined
      }
    }
  }, [opened, closedRecords, enabled, ready, saving, retryTick])
}
