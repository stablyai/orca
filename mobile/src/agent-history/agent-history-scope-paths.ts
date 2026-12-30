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

/** The host's project setups a Project scope reads; empty on hosts that don't list them. */
export type MobileAiVaultProjectSetup = Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'path'>

/** Desktop's scope paths from worktree.ps rows; Project spans every repo the host files under the active repo's project. */
export function deriveMobileAiVaultScopePaths(
  scope: AiVaultScope,
  activeWorktree: ScopeWorktree | null,
  liveWorktrees: readonly ScopeWorktree[],
  projectSetups: readonly MobileAiVaultProjectSetup[] = []
): string[] {
  if (!activeWorktree || typeof activeWorktree.path !== 'string') {
    return []
  }
  // Desktop's resolveActiveProjectKey: the repo's setup names its project, else the repo is its own.
  const setup = projectSetups.find((candidate) => candidate.repoId === activeWorktree.repoId)
  return deriveAiVaultScopeSessionPaths(
    toScopePathWorktree(activeWorktree),
    liveWorktrees.filter((worktree) => typeof worktree.path === 'string').map(toScopePathWorktree),
    {
      scope,
      activeProjectKey: toAiVaultProjectKey(setup?.projectId, activeWorktree.repoId),
      projectHostSetupProjection: { setups: projectSetups }
    }
  )
}

export function isMobileAiVaultScopeResolved(
  scope: AiVaultScope,
  scopePaths: readonly string[]
): boolean {
  return scope === 'all' || scopePaths.length > 0
}

/** A scoped scan with no paths would be treated by the host as All. */
export function mobileAiVaultScanScopeArgs(
  scope: AiVaultScope,
  scopePaths: readonly string[]
): Pick<AiVaultListArgs, 'scopePaths' | 'scopeOnly'> | null {
  return isMobileAiVaultScopeResolved(scope, scopePaths)
    ? boundedAiVaultScopeArgs(scopePaths, scope !== 'all')
    : null
}

function toScopePathWorktree(worktree: ScopeWorktree) {
  return {
    id: worktree.worktreeId,
    path: worktree.path,
    repoId: worktree.repoId,
    priorWorktreeIds: worktree.priorWorktreeIds
  }
}
