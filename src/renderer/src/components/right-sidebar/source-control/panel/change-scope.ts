import type {
  GitHistoryItem,
  GitHistoryResult
} from '../../../../../../shared/git/history/git-history-types'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { foldSearchText } from '#shared/locale-lowercase-index'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStagingArea } from '#shared/git/status/git-status-types'
import {
  includesComposedSearchText,
  toSearchWords
} from '../../../../../../shared/quick-open/quick-open-path-search'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'
import type { SourceControlViewMode } from '#shared/ui-chrome/ui-chrome-types'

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
    }

export type SourceControlCommitScopeFiles =
  | { commitId: string; status: 'loading' | 'retrying' }
  | { commitId: string; status: 'error'; error: string }
  | { commitId: string; status: 'ready'; entries: GitBranchChangeEntry[] }

export const ALL_CHANGES_SCOPE: SourceControlChangeScope = { kind: 'all' }

type ChangeScopeSession = {
  scope: SourceControlChangeScope
  commitViewMode: SourceControlViewMode
}

const defaultScopeSession: ChangeScopeSession = { scope: ALL_CHANGES_SCOPE, commitViewMode: 'tree' }

// Survives sidebar-tab unmounts per section (folder workspaces mount one per repo); any active worktree switch clears it.
const rememberedScopeSessions = new BoundedMap<string, ChangeScopeSession>({ maxEntries: 64 })

function scopeSessionKey(worktreeId: string, owner: string): string {
  return JSON.stringify([owner, worktreeId])
}

function readScopeSession(worktreeId: string | null, owner: string): ChangeScopeSession {
  return (
    (worktreeId ? rememberedScopeSessions.get(scopeSessionKey(worktreeId, owner)) : undefined) ??
    defaultScopeSession
  )
}

function updateScopeSession(
  worktreeId: string | null,
  owner: string,
  update: Partial<ChangeScopeSession>
): void {
  if (!worktreeId) {
    return
  }
  const key = scopeSessionKey(worktreeId, owner)
  const session = { ...(rememberedScopeSessions.peek(key) ?? defaultScopeSession), ...update }
  if (session.scope.kind === 'all' && session.commitViewMode === 'tree') {
    rememberedScopeSessions.delete(key)
  } else {
    rememberedScopeSessions.set(key, session)
  }
}

export function readRememberedChangeScope(
  worktreeId: string | null,
  owner: string
): SourceControlChangeScope {
  return readScopeSession(worktreeId, owner).scope
}

export function rememberChangeScope(
  worktreeId: string | null,
  scope: SourceControlChangeScope,
  owner: string
): void {
  updateScopeSession(worktreeId, owner, { scope })
}

export function readRememberedCommitViewMode(
  worktreeId: string | null,
  owner: string
): SourceControlViewMode {
  return readScopeSession(worktreeId, owner).commitViewMode
}

export function rememberCommitViewMode(
  worktreeId: string | null,
  commitViewMode: SourceControlViewMode,
  owner: string
): void {
  updateScopeSession(worktreeId, owner, { commitViewMode })
}

let scopeSessionRevision = 0
const scopeSessionListeners = createListenerSet()

export function getChangeScopeSessionRevision(): number {
  return scopeSessionRevision
}

export const subscribeChangeScopeSession = scopeSessionListeners.subscribe

export function clearRememberedChangeScope(): void {
  rememberedScopeSessions.clear()
  scopeSessionRevision += 1
  scopeSessionListeners.notify()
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
  const words = toSearchWords(rawQuery)
  if (words.length === 0) {
    return items
  }
  return items.filter((item) => {
    const subject = foldSearchText(item.subject)
    const author = item.author !== undefined ? foldSearchText(item.author) : ''
    return words.every(
      (word) =>
        includesComposedSearchText(subject, word) ||
        item.id.startsWith(word.lower) ||
        (author !== '' && includesComposedSearchText(author, word))
    )
  })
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
  entries: readonly { path: string; added?: number; removed?: number; area?: GitStagingArea }[]
): ChangeScopeSummary {
  const paths = new Set<string>()
  let added = 0
  let removed = 0
  let known = true
  for (const entry of entries) {
    paths.add(entry.path)
    // Why: an untracked text file's count has additions only; no removals is known, not unknown.
    const rowRemoved = entry.removed ?? (entry.area === 'untracked' ? 0 : undefined)
    if (entry.added === undefined || rowRemoved === undefined) {
      known = false
    } else {
      added += entry.added
      removed += rowRemoved
    }
  }
  return { files: paths.size, lines: known ? { added, removed } : null }
}
