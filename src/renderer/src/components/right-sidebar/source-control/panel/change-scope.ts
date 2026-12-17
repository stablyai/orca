import type {
  GitHistoryItem,
  GitHistoryResult
} from '../../../../../../shared/git/history/git-history-types'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'

/** Which commits COMMITTED shows: the whole branch (`all`) or one picked commit. */
export type SourceControlChangeScope =
  | { kind: 'all' }
  | {
      kind: 'commit'
      commit: GitHistoryItem
      /** The page the commit was picked from, so later pages can prove it left the branch. */
      pickedBaseOid: string | null
      pickedFromBranchPage: boolean
    }

export type SourceControlCommitScopeFiles =
  | { commitId: string; status: 'loading' | 'retrying' }
  | { commitId: string; status: 'error'; error: string }
  | { commitId: string; status: 'ready'; entries: GitBranchChangeEntry[] }

export const ALL_CHANGES_SCOPE: SourceControlChangeScope = { kind: 'all' }

// Survives sidebar-tab unmounts per section (folder workspaces mount one per repo); any active worktree switch clears it.
const rememberedScopes = new BoundedMap<string, SourceControlChangeScope>({ maxEntries: 64 })

function rememberedScopeKey(worktreeId: string, owner: string): string {
  return JSON.stringify([owner, worktreeId])
}

export function readRememberedChangeScope(
  worktreeId: string | null,
  owner: string
): SourceControlChangeScope {
  return (
    (worktreeId ? rememberedScopes.get(rememberedScopeKey(worktreeId, owner)) : undefined) ??
    ALL_CHANGES_SCOPE
  )
}

export function rememberChangeScope(
  worktreeId: string | null,
  scope: SourceControlChangeScope,
  owner: string
): void {
  if (!worktreeId) {
    return
  }
  const key = rememberedScopeKey(worktreeId, owner)
  if (scope.kind === 'all') {
    rememberedScopes.delete(key)
  } else {
    rememberedScopes.set(key, scope)
  }
}

let scopeSessionRevision = 0
const scopeSessionListeners = new Set<() => void>()

export function getChangeScopeSessionRevision(): number {
  return scopeSessionRevision
}

export function subscribeChangeScopeSession(listener: () => void): () => void {
  scopeSessionListeners.add(listener)
  return () => scopeSessionListeners.delete(listener)
}

export function clearRememberedChangeScope(): void {
  rememberedScopes.clear()
  scopeSessionRevision += 1
  for (const listener of scopeSessionListeners) {
    listener()
  }
}

export function changeScopeKey(scope: SourceControlChangeScope): string {
  return scope.kind === 'commit' ? `commit:${scope.commit.id}` : scope.kind
}

export function commitScopeFromPage(
  commit: GitHistoryItem,
  page: GitHistoryResult
): SourceControlChangeScope {
  return {
    kind: 'commit',
    commit,
    pickedBaseOid: page.branch?.baseRef.revision ?? null,
    pickedFromBranchPage: page.branch !== undefined
  }
}

/** True only when a complete page for the current HEAD and the pick's range lacks the commit. */
export function provesPickedCommitGone(
  scope: Extract<SourceControlChangeScope, { kind: 'commit' }>,
  page: GitHistoryResult,
  statusHead: string | null
): boolean {
  if (page.hasMore || !statusHead || page.currentRef?.revision !== statusHead) {
    return false
  }
  if (page.items.some((item) => item.id === scope.commit.id)) {
    return false
  }
  // A moved base changes the range, so absence would not mean the commit left HEAD.
  return page.branch
    ? scope.pickedFromBranchPage && page.branch.baseRef.revision === scope.pickedBaseOid
    : !scope.pickedFromBranchPage
}

/** Subjects, authors or pasted queries can be NFD (macOS file names); match either spelling. */
export function filterHistoryCommits(
  items: readonly GitHistoryItem[],
  rawQuery: string
): readonly GitHistoryItem[] {
  const query = rawQuery.trim()
  if (!query) {
    return items
  }
  const folded = toComposedSearchQuery(query)
  return items.filter(
    (item) =>
      includesComposedSearchText(item.subject.toLowerCase(), folded) ||
      item.id.startsWith(folded.lower) ||
      (item.author !== undefined && includesComposedSearchText(item.author.toLowerCase(), folded))
  )
}

/** Mirrors the host's branch cut, known before any page loads so the label never changes on open. */
export function listsRecentCommits(compareBaseRef: string | null, branchName: string): boolean {
  const base = compareBaseRef?.trim().replace(/^refs\/(heads|remotes)\//, '')
  if (!base || !branchName) {
    return true
  }
  // On the base itself (main vs origin/main) the host keeps HEAD's whole history.
  return base === branchName || base.slice(base.indexOf('/') + 1) === branchName
}

export function shortCommitId(item: GitHistoryItem): string {
  return item.displayId ?? item.id.slice(0, 7)
}
