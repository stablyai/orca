import { useLayoutEffect } from 'react'
import type { Worktree } from '../../../../shared/worktree/types'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import type { AppState } from '@/store/types'

type Membership = ReadonlyMap<string, { row: Worktree }>
let mounted: Membership | null = null
const listeners = new Set<() => void>()

function publishSidebarMembership(next: Membership | null): void {
  if (mounted === next) {
    return
  }
  mounted = next
  for (const listener of listeners) {
    listener()
  }
}
export function usePublishedSidebarMembership(membership: Membership): void {
  useLayoutEffect(() => {
    publishSidebarMembership(membership)
  }, [membership])
  useLayoutEffect(() => () => publishSidebarMembership(null), [])
}
export const readSidebarMembership = () => mounted
export function subscribeSidebarMembership(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function indexChatWorkspaces(rows: Iterable<Worktree>): Map<string, Worktree[]> {
  const byId = new Map<string, Worktree[]>()
  for (const row of rows) {
    if (row.isArchived) {
      continue
    }
    const owners = byId.get(row.id)
    if (owners) {
      owners.push(row)
    } else {
      byId.set(row.id, [row])
    }
  }
  return byId
}

/** One stable conversation address can have several tabs, pinned occurrences or host aliases. */
export function createSidebarUnreadCountSelector(
  chats: ReadonlyMap<string, string>,
  byId: ReadonlyMap<string, Worktree[]>
): (state: AppState) => number {
  const selectors = Array.from(new Set(chats.values())).flatMap((id) =>
    (byId.get(id) ?? []).map((workspace) =>
      getSharedWorktreeAgentRowsSelector(id, workspace.hostId)
    )
  )
  let previous: ReturnType<(typeof selectors)[number]>[] = []
  let count = 0
  return (state) => {
    const lists = selectors.map((select) => select(state))
    if (lists.length !== previous.length || lists.some((list, i) => list !== previous[i])) {
      previous = lists
      const seen = new Set<string>()
      for (const list of lists) {
        for (const row of list) {
          if (chats.has(row.paneKey)) {
            seen.add(row.paneKey)
          }
        }
      }
      count = seen.size
    }
    return count
  }
}
