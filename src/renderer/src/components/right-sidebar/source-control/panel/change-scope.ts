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

/** Which changes the Source Control list shows; Staged/Changes/Committed on Branch is `all`. */
export type SourceControlChangeScope =
  | { kind: 'all' }
  | { kind: 'uncommitted' }
  | {
      kind: 'commit'
      commit: GitHistoryItem
      /** The page the commit was picked from, so later pages can prove it left the branch. */
      pickedBaseOid: string | null
      pickedFromBranchPage: boolean
      /** 图谱页可能包含分支范围外的提交，不能仅凭分支页缺席就判定提交消失。 */
      pickedFromGraphPage?: boolean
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

export function commitScopeFromGraphPage(
  commit: GitHistoryItem,
  page: GitHistoryResult
): SourceControlChangeScope {
  return {
    kind: 'commit',
    commit,
    pickedBaseOid: page.branch?.baseRef.revision ?? null,
    pickedFromBranchPage: false,
    pickedFromGraphPage: true
  }
}

export function reconcileGraphPickedCommit(
  scope: SourceControlChangeScope,
  result: GitHistoryResult
): SourceControlChangeScope | null {
  if (scope.kind !== 'commit' || !scope.pickedFromGraphPage) {
    return null
  }
  const shown = result.items.find((item) => item.id === scope.commit.id)
  if (shown) {
    return shown.parentIds.join() === scope.commit.parentIds.join()
      ? null
      : { ...scope, commit: shown }
  }
  return result.hasMore ? null : ALL_CHANGES_SCOPE
}

/** True only when a complete page for the current HEAD and the pick's range lacks the commit. */
export function provesPickedCommitGone(
  scope: Extract<SourceControlChangeScope, { kind: 'commit' }>,
  page: GitHistoryResult,
  statusHead: string | null
): boolean {
  if (scope.pickedFromGraphPage) {
    return false
  }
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

export function shortCommitId(item: GitHistoryItem): string {
  return item.displayId ?? item.id.slice(0, 7)
}

export type ChangeScopeSummary = {
  files: number
  /** Null when any row's counts are unknown (binary, unavailable), so no partial total is shown. */
  lines: { added: number; removed: number } | null
}

export function summarizeChangeScopeEntries(
  entries: readonly { path: string; added?: number; removed?: number }[]
): ChangeScopeSummary {
  const paths = new Set<string>()
  let added = 0
  let removed = 0
  let known = true
  for (const entry of entries) {
    paths.add(entry.path)
    if (entry.added === undefined || entry.removed === undefined) {
      known = false
    } else {
      added += entry.added
      removed += entry.removed
    }
  }
  return { files: paths.size, lines: known ? { added, removed } : null }
}
