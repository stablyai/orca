import { deriveAiVaultScopeSessionPaths } from '../../../src/shared/ai-vault/scanning/ai-vault-scope-paths'
import { toAiVaultProjectKey } from '../../../src/shared/ai-vault/scanning/ai-vault-project-key'
import {
  boundedAiVaultScopeArgs,
  type AiVaultListArgs,
  type AiVaultScope
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { ProjectHostSetup } from '../../../src/shared/project/project-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

type ScopeWorktree = Pick<Worktree, 'worktreeId' | 'path' | 'repoId' | 'priorWorktreeIds'>

/** History's scopes on the phone: the host's three, plus Bookmarks, which lists bookmarked sessions from every project. */
export type MobileAgentHistoryScope = AiVaultScope | 'bookmarks'

/** The host's project setups a Project scope reads; empty on hosts that don't list them. */
export type MobileAiVaultProjectSetup = Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'path'>

/** Desktop's scope paths from worktree.ps rows; Project spans every repo the host files under the active repo's project. */
export function deriveMobileAiVaultScopePaths(
  scope: AiVaultScope,
  activeWorktree: ScopeWorktree | null,
  liveWorktrees: readonly ScopeWorktree[],
  projectSetups: readonly MobileAiVaultProjectSetup[] = []
): string[] {
  if (!activeWorktree) {
    return []
  }
  // Desktop's resolveActiveProjectKey: the repo's setup names its project, else the repo is its own.
  const setup = projectSetups.find((candidate) => candidate.repoId === activeWorktree.repoId)
  return deriveAiVaultScopeSessionPaths(
    toScopePathWorktree(activeWorktree),
    liveWorktrees.map(toScopePathWorktree),
    {
      scope,
      activeProjectKey: toAiVaultProjectKey(setup?.projectId, activeWorktree.repoId),
      projectHostSetupProjection: { setups: projectSetups }
    }
  )
}

/**
 * The scope sent to the host: capped because older hosts reject oversized scopePaths; All keeps the
 * recency scan, and Bookmarks scans only the bookmarked folders when they cover every bookmark.
 */
export function mobileAiVaultScanScopeArgs(
  scope: MobileAgentHistoryScope,
  scopePaths: readonly string[],
  bookmarksScopeOnly = false
): Pick<AiVaultListArgs, 'scopePaths' | 'scopeOnly'> {
  return boundedAiVaultScopeArgs(
    scopePaths,
    scope === 'bookmarks' ? bookmarksScopeOnly : scope !== 'all'
  )
}

function toScopePathWorktree(worktree: ScopeWorktree) {
  return {
    id: worktree.worktreeId,
    path: worktree.path,
    repoId: worktree.repoId,
    priorWorktreeIds: worktree.priorWorktreeIds
  }
}

/** One history query's input: the scope, plus the Bookmarks scope's folders and scan mode. */
export type HistoryInput = {
  scope: MobileAgentHistoryScope
  bookmarkFolders: string | null
  bookmarksScopeOnly: boolean
}

/** One query's identity: a Bookmarks read of other folders is another query. */
export function historyInputKey(input: HistoryInput): string {
  return JSON.stringify([input.scope, input.bookmarkFolders, input.bookmarksScopeOnly])
}
