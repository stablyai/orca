import { useMemo } from 'react'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultScope,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultBookmarkKey,
  aiVaultBookmarkScanScope
} from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { AiVaultBookmarkStatus } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmark-store'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { deriveAiVaultScopeSessionPaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import type { AiVaultBookmarkListSummary } from '../session-list/AiVaultSessionListStates'
import type { AiVaultPanelScope } from './ai-vault-scope-state'
import {
  refreshAiVaultSessionBookmarks,
  useAiVaultSessionBookmarks,
  useRefreshAiVaultSessionBookmarksOnMount
} from './ai-vault-session-bookmarks'

function retryBookmarks(): void {
  void refreshAiVaultSessionBookmarks()
}

/** The Bookmarks scope's list states: what the scan found before the search and filters, and a retry. */
export function useAiVaultBookmarkListSummary(
  bookmarks: { count: number; keys: ReadonlySet<string>; status: AiVaultBookmarkStatus } | null,
  sessions: readonly AiVaultSession[]
): AiVaultBookmarkListSummary | undefined {
  return useMemo(
    () =>
      bookmarks
        ? {
            count: bookmarks.count,
            status: bookmarks.status,
            found: sessions.filter((session) => bookmarks.keys.has(aiVaultBookmarkKey(session)))
              .length,
            retry: retryBookmarks
          }
        : undefined,
    [bookmarks, sessions]
  )
}

/** What the panel scans for its scope; Bookmarks scans and filters like All, then keeps bookmarked rows. */
export function useAiVaultPanelScanScope({
  panelScope,
  activeWorktree,
  allWorktrees,
  activeProjectKey,
  projectHostSetupProjection
}: {
  panelScope: AiVaultPanelScope
  activeWorktree: Worktree | null
  allWorktrees: readonly Worktree[]
  activeProjectKey: string | null
  projectHostSetupProjection: { setups: readonly ProjectHostSetup[] }
}) {
  useRefreshAiVaultSessionBookmarksOnMount()
  const { bookmarks, keys, status } = useAiVaultSessionBookmarks()
  const bookmarkScan = useMemo(
    () => aiVaultBookmarkScanScope(bookmarks, AI_VAULT_SCOPE_PATHS_MAX_COUNT),
    [bookmarks]
  )
  const bookmarksView = panelScope === 'bookmarks'
  const scope: AiVaultScope = bookmarksView ? 'all' : panelScope
  // Sent to the scanner so scoped views surface sessions older than the global cap.
  const scopePaths = useMemo(
    () =>
      bookmarksView
        ? bookmarkScan.scopePaths
        : deriveAiVaultScopeSessionPaths(activeWorktree, allWorktrees, {
            scope,
            activeProjectKey,
            projectHostSetupProjection
          }),
    [
      activeProjectKey,
      activeWorktree,
      allWorktrees,
      bookmarkScan.scopePaths,
      bookmarksView,
      projectHostSetupProjection,
      scope
    ]
  )
  const bookmarksSummary = useMemo(
    () => (bookmarksView ? { count: bookmarks.length, keys, status } : null),
    [bookmarks.length, bookmarksView, keys, status]
  )
  return {
    scope,
    scopePaths,
    scopeOnly: bookmarksView ? bookmarkScan.scopeOnly : scope !== 'all',
    bookmarks: bookmarksSummary
  }
}
