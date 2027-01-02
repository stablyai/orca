import type { SidebarThread } from '../thread-record'
import { isSidebarThreadPinned } from './pinned-threads'
import type { ThreadRecords } from './thread-sort'
import { firstAgentMessage } from './unnamed-thread-name'

export type ThreadFilterOptions = {
  titleOf?: (thread: SidebarThread) => string
  reviewOf?: (thread: SidebarThread) => { number: number; provider?: string } | null
}

function reviewToken(number: number | null | undefined, gitlab = false): string {
  if (number === null || number === undefined) {
    return ''
  }
  return `${gitlab ? '!' : '#'}${number} ${number}`
}

export function matchesThreadFilter(
  thread: SidebarThread,
  tokens: readonly string[],
  unreadOnly: boolean,
  options?: ThreadFilterOptions
): boolean {
  if (unreadOnly && !thread.unread) {
    return false
  }
  if (tokens.length === 0) {
    return true
  }
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const resolvedReview = options?.reviewOf?.(thread)
  const haystack = [
    thread.paneTitle,
    thread.tab.title,
    thread.tab.customTitle,
    entry ? firstAgentMessage(entry) : '',
    options?.titleOf?.(thread),
    entry?.prompt,
    thread.repo?.displayName,
    thread.worktree.displayName,
    thread.worktree.branch,
    reviewToken(thread.worktree.linkedPR),
    reviewToken(thread.worktree.linkedGitLabMR, true),
    reviewToken(thread.worktree.linkedBitbucketPR),
    reviewToken(thread.worktree.linkedAzureDevOpsPR),
    reviewToken(thread.worktree.linkedGiteaPR),
    resolvedReview ? reviewToken(resolvedReview.number, resolvedReview.provider === 'gitlab') : ''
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
  unreadOnly: boolean,
  options?: ThreadFilterOptions
): SidebarThread[] {
  const tokens = tokenizeThreadFilter(query)
  if (tokens.length === 0 && !unreadOnly) {
    return [...threads]
  }
  return threads.filter((thread) => matchesThreadFilter(thread, tokens, unreadOnly, options))
}

export function splitPinnedThreads(
  threads: readonly SidebarThread[],
  pinnedKeys: ReadonlySet<string> | undefined,
  records?: ThreadRecords
): { pinned: SidebarThread[]; rest: SidebarThread[] } {
  if (!pinnedKeys || pinnedKeys.size === 0) {
    return { pinned: [], rest: [...threads] }
  }
  const pinned: SidebarThread[] = []
  const rest: SidebarThread[] = []
  for (const thread of threads) {
    if (isSidebarThreadPinned(thread, pinnedKeys, records)) {
      pinned.push(thread)
    } else {
      rest.push(thread)
    }
  }
  return { pinned, rest }
}
