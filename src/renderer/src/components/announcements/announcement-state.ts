import { useEffect, useState } from 'react'
import { create } from 'zustand'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'

const CLOSED_KEY = 'orca.announcements.closed.v1'
const LAST_KEY = 'orca.announcements.corner.v1'
const DAY_MS = 24 * 60 * 60_000
const MAX_CLOSED = 200

function read(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function save(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Keep the in-memory dismissal even when storage is full.
  }
}

function readClosed(): string[] {
  const saved = read(CLOSED_KEY)
  return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
}

type LastAnnouncement = { id: string; at: number; showing?: boolean }

function readLast(): LastAnnouncement | null {
  const saved = read(LAST_KEY)
  return saved &&
    typeof saved === 'object' &&
    'id' in saved &&
    typeof saved.id === 'string' &&
    'at' in saved &&
    typeof saved.at === 'number'
    ? { id: saved.id, at: saved.at }
    : null
}

const useAnnouncements = create<{
  changedAt: number
  closed: ReadonlySet<string>
  last: LastAnnouncement | null
}>(() => ({ changedAt: Date.now(), closed: new Set(readClosed()), last: readLast() }))

export function useCurrentAnnouncement(
  published: readonly RemoteAnnouncement[]
): RemoteAnnouncement | null {
  const closed = useAnnouncements((state) => state.closed)
  const last = useAnnouncements((state) => state.last)
  const changedAt = useAnnouncements((state) => state.changedAt)
  const [clock, setClock] = useState(Date.now)
  const now = Math.max(clock, changedAt)
  let current: RemoteAnnouncement | null = null
  let next = Infinity
  for (const entry of published) {
    if (closed.has(entry.id)) {
      continue
    }
    const start = Date.parse(entry.startsAt)
    const end = entry.endsAt ? Date.parse(entry.endsAt) : Infinity
    if (end <= now) {
      continue
    }
    if (start > now) {
      next = Math.min(next, start)
      continue
    }
    current = entry
    next = Math.min(next, end)
    break
  }
  if (current && last && current.id !== last.id) {
    const until = last.at + DAY_MS
    if (last.showing || (now >= last.at && now < until)) {
      current = null
      if (!last.showing) {
        next = Math.min(next, until)
      }
    }
  }
  useEffect(() => {
    if (!Number.isFinite(next)) {
      return
    }
    // Recheck on resume because desktop sleep can suspend the deadline timer.
    let stopped = false
    let timer: number | undefined
    function check(): void {
      window.clearTimeout(timer)
      if (stopped || !getWindowParkVisible()) {
        return
      }
      const remaining = next - Date.now()
      if (remaining <= 0) {
        setClock(Date.now())
      } else {
        timer = window.setTimeout(() => check(), Math.min(remaining, DAY_MS))
      }
    }
    const onResume = (): void => check()
    check()
    const unsubscribe = subscribeWindowParkVisibility(onResume)
    window.addEventListener('focus', onResume)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      unsubscribe()
      window.removeEventListener('focus', onResume)
    }
  }, [next])
  return current
}

/** The corner queue identifies the whole feed as one promo. Space distinct entries too. */
export function noteCornerShown(id: string): () => void {
  const record = (showing: boolean): void => {
    const last = { id, at: Date.now(), showing }
    useAnnouncements.setState({ last, changedAt: last.at })
    save(LAST_KEY, last)
  }
  record(true)
  return () => {
    const { last } = useAnnouncements.getState()
    if (last?.id === id && last.showing) {
      record(false)
    }
  }
}

export function closeAnnouncement(id: string, published: readonly RemoteAnnouncement[]): void {
  const { closed } = useAnnouncements.getState()
  const history = [...new Set([...readClosed(), ...closed, id])]
  const active = new Set(published.map((entry) => entry.id))
  const retained = history.filter(
    (key, index) => active.has(key) || index >= history.length - MAX_CLOSED
  )
  const last = { id, at: Date.now() }
  useAnnouncements.setState({ closed: new Set(retained), last, changedAt: last.at })
  save(LAST_KEY, last)
  save(CLOSED_KEY, retained)
}
