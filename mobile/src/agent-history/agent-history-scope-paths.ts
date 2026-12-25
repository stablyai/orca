import { deriveAiVaultScopeSessionPaths } from '../../../src/shared/ai-vault/scanning/ai-vault-scope-paths'
import { toAiVaultProjectKey } from '../../../src/shared/ai-vault/scanning/ai-vault-project-key'
import {
  aiVaultWorkspaceScopeListArgs,
  deriveAiVaultWorkspaceScopeOwner,
  type AiVaultWorkspaceScopeOwner
} from '../../../src/shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import {
  boundedAiVaultScopeArgs,
  type AiVaultListArgs,
  type AiVaultScope
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { ProjectHostSetup } from '../../../src/shared/project/project-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

type ScopeWorktree = Pick<
  Worktree,
  'worktreeId' | 'path' | 'repoId' | 'priorWorktreeIds' | 'hostId' | 'isArchived'
>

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

export function deriveMobileAiVaultWorkspaceOwner(
  activeWorktree: ScopeWorktree | null,
  liveWorktrees: readonly ScopeWorktree[]
): AiVaultWorkspaceScopeOwner | null {
  return deriveAiVaultWorkspaceScopeOwner(
    activeWorktree ? toScopePathWorktree(activeWorktree) : null,
    liveWorktrees.map(toScopePathWorktree)
  )
}

export type MobileAgentHistoryScanScope = {
  scopeFilterPaths: string[]
  activeWorktreeOwner: AiVaultWorkspaceScopeOwner | null
  activeWorktreePath: string | null
}

export function deriveMobileAgentHistoryScanScope(
  scope: AiVaultScope,
  worktreeId: string,
  worktrees: readonly Worktree[],
  projectSetups?: readonly MobileAiVaultProjectSetup[]
): MobileAgentHistoryScanScope {
  const activeWorktree = worktrees.find((worktree) => worktree.worktreeId === worktreeId) ?? null
  return {
    // Reuse host hint prefixes for client narrowing: host union only widens; All is not narrowed.
    scopeFilterPaths: deriveMobileAiVaultScopePaths(
      scope,
      activeWorktree,
      worktrees,
      projectSetups
    ),
    activeWorktreeOwner:
      scope === 'workspace' ? deriveMobileAiVaultWorkspaceOwner(activeWorktree, worktrees) : null,
    activeWorktreePath: activeWorktree?.path ?? null
  }
}

export function mobileWorkspaceOwnerKey(owner: AiVaultWorkspaceScopeOwner | null): string | null {
  if (!owner?.worktreeId) {
    return null
  }
  const prior = owner.priorWorktreeIds ? [...owner.priorWorktreeIds].sort().join('\0') : ''
  return `${owner.worktreeId}\0${owner.sharesPath ? '1' : '0'}\0${prior}`
}

/** The scope sent to the host: capped because older hosts reject oversized scopePaths; All keeps the recency scan. */
export function mobileAiVaultScanScopeArgs(
  scope: AiVaultScope,
  scopePaths: readonly string[],
  activeWorktreeOwner?: AiVaultWorkspaceScopeOwner | null
): Pick<
  AiVaultListArgs,
  'scopePaths' | 'scopeOnly' | 'scopeWorkspaceId' | 'scopeWorkspaceSharesPath'
> & { scopeWorkspacePriorIds?: string[] } {
  const bounded = boundedAiVaultScopeArgs(scopePaths, scope !== 'all')
  const { scopeWorkspacePriorIds, ...workspaceRest } =
    bounded.scopeOnly === true && scope === 'workspace'
      ? aiVaultWorkspaceScopeListArgs(activeWorktreeOwner)
      : { scopeWorkspacePriorIds: undefined }
  return {
    ...bounded,
    ...workspaceRest,
    ...(scopeWorkspacePriorIds ? { scopeWorkspacePriorIds: [...scopeWorkspacePriorIds] } : {})
  }
}

function toScopePathWorktree(worktree: ScopeWorktree) {
  return {
    id: worktree.worktreeId,
    path: worktree.path,
    repoId: worktree.repoId,
    priorWorktreeIds: worktree.priorWorktreeIds,
    hostId: worktree.hostId,
    isArchived: worktree.isArchived
  }
}
