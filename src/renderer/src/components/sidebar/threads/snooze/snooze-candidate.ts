import type { SavedThread, SidebarThread } from '../thread-record'

export type SnoozeCandidate = { thread: SidebarThread; record: SavedThread; until: number }

const candidates = new WeakMap<SidebarThread, SnoozeCandidate>()

/** Keep the snooze projection stable across changes to unrelated records. */
export function snoozeCandidate(
  thread: SidebarThread,
  record: SavedThread,
  until: number
): SnoozeCandidate {
  const old = candidates.get(thread)
  if (old?.record === record) {
    return old
  }
  const candidate = { thread, record, until }
  candidates.set(thread, candidate)
  return candidate
}
