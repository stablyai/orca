import { visitSnoozes } from './snooze-order'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import type { SidebarThread } from '../thread-record'
import type { SnoozeCandidate as Candidate } from './snooze-candidate'
import type { useThreadHistory } from '../thread-history'
import { changedThreadKeys, type UnifiedThreads } from '../unified/unified-threads-store'
import { needsUserSince } from './thread-snooze'

const MAX_TIMEOUT_MS = 2_147_483_647
const sameRows = (rows: readonly SidebarThread[] | null) => rows

/** A clock that only moves when `next` passes, also after the computer slept through it. */
function useWakeClock(next: number, setNow: (now: number) => void): void {
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one timer that check() re-arms.
  useEffect(() => {
    if (!Number.isFinite(next)) {
      return
    }
    let timer: number | undefined
    const check = (): void => {
      window.clearTimeout(timer)
      const current = Date.now()
      if (current >= next) {
        setNow(current)
      } else {
        timer = window.setTimeout(check, Math.min(next - current, MAX_TIMEOUT_MS))
      }
    }
    check()
    // A sleeping machine can resume with the same window still visible and focused.
    const stopResume = window.api?.ui?.onSystemResumed?.(check)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      stopResume?.()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [next, setNow])
}

const sameCandidates = (items: readonly Candidate[]) => items
type Present = UnifiedThreads['present']

const noWaiting: ReadonlySet<string> = new Set()

function createWakeSelector() {
  let previous: Present | undefined
  let priorCandidates: ReadonlyMap<string, Candidate> | undefined
  let asking = new Set<string>()
  return (present: Present, candidates: ReadonlyMap<string, Candidate>) => {
    if (!candidates.size) {
      previous = undefined
      priorCandidates = undefined
      if (asking.size) {
        asking = new Set()
      }
      return asking
    }
    if (priorCandidates === candidates && previous === present) {
      return asking
    }
    const delta = previous === present ? [] : previous && changedThreadKeys(previous, present)
    let keys: Iterable<string> = delta ?? candidates.keys()
    if (delta && priorCandidates !== candidates) {
      const changed = new Set(delta)
      for (const [key, candidate] of candidates) {
        if (priorCandidates?.get(key) !== candidate) {
          changed.add(key)
        }
      }
      keys = changed
    }
    let next = asking
    if (priorCandidates !== candidates) {
      next = new Set([...asking].filter((key) => candidates.has(key)))
    }
    for (const key of keys) {
      const candidate = candidates.get(key)
      if (!candidate) {
        continue
      }
      const asks = needsUserSince(present(candidate.thread), candidate.record)
      if (asks !== next.has(key)) {
        if (next === asking) {
          next = new Set(asking)
        }
        if (asks) {
          next.add(key)
        } else {
          next.delete(key)
        }
      }
    }
    previous = present
    priorCandidates = candidates
    asking = next
    return asking
  }
}

export function useSnoozedThreads({
  history,
  waiting,
  enabled,
  tabsRestored,
  threads,
  present
}: {
  history: ReturnType<typeof useThreadHistory>
  waiting: ReadonlyMap<string, unknown> | undefined
  enabled: boolean
  tabsRestored: boolean
  threads: readonly SidebarThread[]
  present: Present
}) {
  const { closed: saved, canEdit, wake } = history
  const openCandidates = useShallow(sameCandidates)(history.snoozed)
  const [now, setNow] = useState(Date.now)
  const byPane = useMemo(() => {
    const byPane = new Map<string, Candidate>()
    if (enabled) {
      for (const candidate of openCandidates) {
        byPane.set(candidate.thread.paneKey, candidate)
      }
    }
    return byPane
  }, [openCandidates, enabled])
  const closed = enabled && tabsRestored ? saved.snoozed : null
  const sorted = useMemo(() => [...byPane.values()].sort((a, b) => a.until - b.until), [byPane])
  // A worker can change its owner's wake state without a presentation delta for the owner.
  const pending = useShallow((keys: ReadonlySet<string>) => keys)(
    useMemo(() => {
      if (!waiting?.size || !byPane.size) {
        return noWaiting
      }
      const [small, large] = waiting.size < byPane.size ? [waiting, byPane] : [byPane, waiting]
      const keys = new Set<string>()
      for (const key of small.keys()) {
        if (large.has(key)) {
          keys.add(key)
        }
      }
      return keys
    }, [waiting, byPane])
  )
  const [selectAsking] = useState(createWakeSelector)
  const asking = selectAsking(present, byPane)
  const { asleep, openSleeping, due, next } = useMemo(() => {
    const asleep = new Set<string>()
    const openSleeping: Candidate[] = []
    const due = new Map<string, Candidate>()
    let next = Infinity
    for (const candidate of sorted) {
      const { thread, record, until } = candidate
      if (until <= now || asking.has(thread.paneKey) || pending.has(thread.paneKey)) {
        due.set(record.key, candidate)
      } else {
        asleep.add(thread.paneKey)
        openSleeping.push(candidate)
        next = Math.min(next, until)
      }
    }
    return { asleep, openSleeping, due, next }
  }, [sorted, asking, now, pending])
  const sleeping = useMemo(() => {
    const due: Candidate[] = []
    let next = Infinity
    visitSnoozes(closed, (item) => {
      if (item.until > now) {
        next = item.until
        return false
      }
      due.push(item)
      return true
    })
    return { due, next }
  }, [closed, now])
  useWakeClock(Math.min(next, sleeping.next), setNow)

  useEffect(() => {
    if (!due.size && !sleeping.due.length) {
      return
    }
    const batch = new Map<string, number>()
    for (const { record, thread, until } of [...due.values(), ...sleeping.due]) {
      if (canEdit(record.key)) {
        batch.set(thread.paneKey, until <= now ? until : Date.now())
      }
    }
    if (batch.size) {
      wake(batch)
    }
  }, [due, sleeping.due, now, canEdit, wake])

  const hidden = useShallow((keys: ReadonlySet<string>) => keys)(asleep)
  const open = useMemo(
    () => (hidden.size ? threads.filter((row) => !hidden.has(row.paneKey)) : null),
    [hidden, threads]
  )
  return {
    threads: useShallow(sameRows)(open) ?? threads,
    snoozed: useShallow(sameCandidates)(openSleeping),
    closedSnoozes: closed,
    snoozedPanes: hidden
  }
}
