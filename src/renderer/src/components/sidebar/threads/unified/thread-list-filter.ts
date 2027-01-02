import type { SidebarThread } from '../thread-record'

export function matchesThreadFilter(
  thread: SidebarThread,
  tokens: readonly string[],
  unreadOnly: boolean
): boolean {
  if (unreadOnly && !thread.unread) {
    return false
  }
  if (tokens.length === 0) {
    return true
  }
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const linkedPr = thread.worktree.linkedPR
  const haystack = [
    thread.paneTitle,
    thread.tab.title,
    thread.tab.customTitle,
    entry?.prompt,
    thread.repo?.displayName,
    thread.worktree.displayName,
    thread.worktree.branch,
    linkedPr !== null && linkedPr !== undefined ? `#${linkedPr} ${linkedPr}` : ''
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  return tokens.every((token) => haystack.includes(token))
}

export function tokenizeThreadFilter(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

export function filterListedThreads(
  threads: readonly SidebarThread[],
  query: string,
  unreadOnly: boolean
): SidebarThread[] {
  const tokens = tokenizeThreadFilter(query)
  if (tokens.length === 0 && !unreadOnly) {
    return [...threads]
  }
  return threads.filter((thread) => matchesThreadFilter(thread, tokens, unreadOnly))
}

export function splitPinnedThreads(
  threads: readonly SidebarThread[],
  pinnedKeys: ReadonlySet<string> | undefined
): { pinned: SidebarThread[]; rest: SidebarThread[] } {
  if (!pinnedKeys || pinnedKeys.size === 0) {
    return { pinned: [], rest: [...threads] }
  }
  const pinned: SidebarThread[] = []
  const rest: SidebarThread[] = []
  for (const thread of threads) {
    if (pinnedKeys.has(thread.paneKey)) {
      pinned.push(thread)
    } else {
      rest.push(thread)
    }
  }
  return { pinned, rest }
}
