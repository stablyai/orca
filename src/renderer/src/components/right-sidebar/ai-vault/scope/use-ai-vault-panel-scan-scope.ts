import { useMemo } from 'react'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultScope
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultBookmarkScanScope } from '../../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { deriveAiVaultScopeSessionPaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import type { AiVaultPanelScope } from './ai-vault-scope-state'
import {
  useAiVaultSessionBookmarks,
  useRefreshAiVaultSessionBookmarksOnMount
} from './ai-vault-session-bookmarks'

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
  return {
    scope,
    scopePaths,
    scopeOnly: bookmarksView ? bookmarkScan.scopeOnly : scope !== 'all',
    bookmarks: bookmarksView ? { count: bookmarks.length, keys, status } : null
  }
}
