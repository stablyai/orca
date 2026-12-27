import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  type ExecutionHostId,
  getRepoExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'

import { isLegacyRepoForExternalWorktreeVisibility } from '../../../shared/worktree/visibility/external-worktree-visibility'
import { applyExternalWorktreeImport } from '../../../shared/worktree/visibility/external-worktree-inbox'
import type { ExternalWorktreeImportBase } from '../../../shared/worktree/visibility/external-worktree-inbox'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import { isGitHubAvatarOf } from '../../../shared/repository/appearance/repo-icon'
import { normalizeRepoWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { normalizeWorktreeVisibilitySourcePreferences } from '../../../shared/worktree/visibility/visibility-sources'
import { normalizeExcludePathPrefixes } from '#shared/quick-open/quick-open-filter'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { invalidateGhAccountTokenCache } from '../../github/accounts/gh-account-token'
import { sanitizeRepoUpdatesForPersistence } from './repo-sanitization'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'

export type RepoUpdateMutationOperations = {
  state: Pick<PersistedState, 'repos' | 'projectGroups' | 'worktreeMeta'> &
    Partial<Pick<PersistedState, 'settings'>>
  bumpLocalWorktreeScanGeneration: (repoId: string) => void
  syncProjectHostSetupCompatibilityState: () => void
  scheduleSave: (options?: { preservesRoutingCatalog?: boolean }) => void
  hydrateRepo: (repo: Repo) => Repo
}

/** Use the stored row's host stamp; distinguish host mismatch from missing rows so enrichment cannot silently disappear (#22421). */
export function findRepoRowForHostScopedWrite(
  repos: readonly Repo[],
  id: string,
  hostId: ExecutionHostId
): Repo | undefined {
  const matched = repos.find(
    (candidate) => candidate.id === id && getRepoExecutionHostId(candidate) === hostId
  )
  if (matched) {
    return matched
  }
  const storedHostIds = repos
    .filter((candidate) => candidate.id === id)
    .map((candidate) => getRepoExecutionHostId(candidate))
  if (storedHostIds.length > 0) {
    console.error(
      `[persistence] Discarded a repo update for ${id}: requested host ${hostId}, but the row is stored on ${storedHostIds.join(', ')}. Address updateRepo by the row's own executionHostId stamp.`
    )
  }
  return undefined
}

/** Switching to git-only listing must not hide folder workspaces and trigger saved-tab purging. */
function assertKindChangeKeepsFolderWorkspaces(
  repo: Repo,
  nextKind: Repo['kind'] | undefined,
  worktreeMeta: PersistedState['worktreeMeta']
): void {
  if (nextKind !== 'git' || !isFolderRepo(repo)) {
    return
  }
  const count = findExtraFolderWorkspaceIds(repo, worktreeMeta).length
  if (count > 0) {
    throw new Error(
      `This folder project has ${count} other workspace${count === 1 ? '' : 's'} that a Git project can't show, so its type was not changed. Delete ${count === 1 ? 'that workspace' : 'those workspaces'} first, or keep it as a folder project.`
    )
  }
}

export class RepoUpdatePersistenceOperations {
  constructor(private readonly operations: RepoUpdateMutationOperations) {}

  private get state(): Pick<PersistedState, 'repos' | 'projectGroups' | 'worktreeMeta'> {
    return this.operations.state
  }

  private bumpLocalWorktreeScanGeneration(repoId: string): void {
    this.operations.bumpLocalWorktreeScanGeneration(repoId)
  }

  private syncProjectHostSetupCompatibilityState(): void {
    this.operations.syncProjectHostSetupCompatibilityState()
  }

  private scheduleSave(options?: { preservesRoutingCatalog?: boolean }): void {
    this.operations.scheduleSave(options)
  }

  private hydrateRepo(repo: Repo): Repo {
    return this.operations.hydrateRepo(repo)
  }

  updateRepo(
    target: RepoHostTarget,
    updates: Partial<
      Pick<
        Repo,
        | 'displayName'
        | 'badgeColor'
        | 'repoIcon'
        | 'upstream'
        | 'gitRemoteIdentity'
        | 'hookSettings'
        | 'editorFormatter'
        | 'worktreeBaseRef'
        | 'worktreeBasePath'
        | 'kind'
        | 'folderUpgradeGitRootPath'
        | 'keepFolderKind'
        | 'executionHostId'
        | 'symlinkPaths'
        | 'dictationTerms'
        | 'issueSourcePreference'
        | 'defaultJiraProject'
        | 'forkSyncMode'
        | 'agentWorkspaceTrust'
        | 'externalWorktreeVisibilityPromptDismissedAt'
        | 'externalWorktreeInboxBaselinePaths'
        | 'importedExternalWorktreePaths'
        | 'forgottenWorktreePaths'
        | 'customWorktreeVisibilitySources'
        | 'worktreeVisibilitySourcePreferences'
        | 'projectGroupId'
        | 'projectHostSetupMethod'
        | 'linkedFolderProjectId'
        | 'markdownExcludedPaths'
      >
    > & {
      projectGroupOrder?: number | null
      externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
      agentWorktreeVisibility?: Repo['agentWorktreeVisibility'] | null
      sourceControlAi?: Repo['sourceControlAi'] | null
      workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
      externalWorktreeDiscoverySuppressedAt?: Repo['externalWorktreeDiscoverySuppressedAt'] | null
      hiddenAt?: Repo['hiddenAt'] | null
      ghAccount?: GhAccountBinding | null
      browserProfileId?: string | null
    } & ExternalWorktreeImportBase
  ): Repo | null {
    const repo = findRepoRowForHostScopedWrite(
      this.state.repos,
      target.id,
      getRepoExecutionHostId(target)
    )
    if (!repo) {
      return null
    }
    const bound = repo.linkedFolderProjectId
    if (bound && 'linkedFolderProjectId' in updates && updates.linkedFolderProjectId !== bound) {
      throw new Error('This folder is already linked to another project.')
    }
    assertKindChangeKeepsFolderWorkspaces(repo, updates.kind, this.state.worktreeMeta)
    if (updates.kind === 'folder' && !isFolderRepo(repo)) {
      repo.hadGitWorktreeCatalog = true
    }
    const previousGhAccount = repo.ghAccount
    const previousExecutionHostId = getRepoExecutionHostId(repo)
    const previousKind = repo.kind
    const sanitizedUpdates = sanitizeRepoUpdatesForPersistence(updates)
    if (!isFolderRepo(repo) || sanitizedUpdates.kind === 'git') {
      delete repo.keepFolderKind
    }
    applyExternalWorktreeImport(repo, sanitizedUpdates)
    if (
      'executionHostId' in updates &&
      getRepoExecutionHostId({ ...repo, ...updates }) !== getRepoExecutionHostId(repo)
    ) {
      delete repo.folderUpgradeGitRootPath
      delete sanitizedUpdates.folderUpgradeGitRootPath
    }
    if (
      'agentWorktreeVisibility' in sanitizedUpdates &&
      !('worktreeVisibilitySourcePreferences' in sanitizedUpdates) &&
      (sanitizedUpdates.agentWorktreeVisibility === 'hide' ||
        sanitizedUpdates.agentWorktreeVisibility === 'show')
    ) {
      // Validate merged legacy preferences too or corrupt stored maps bypass patch validation.
      const preferences = normalizeWorktreeVisibilitySourcePreferences({
        ...repo.worktreeVisibilitySourcePreferences,
        builtIn: {
          claude: sanitizedUpdates.agentWorktreeVisibility,
          gsd: sanitizedUpdates.agentWorktreeVisibility
        }
      })
      if (preferences) {
        sanitizedUpdates.worktreeVisibilitySourcePreferences = preferences
      }
    }
    if ('projectGroupId' in sanitizedUpdates) {
      const nextGroupId = sanitizedUpdates.projectGroupId
      if (
        typeof nextGroupId !== 'string' ||
        nextGroupId.trim().length === 0 ||
        !this.state.projectGroups.some((group) => group.id === nextGroupId)
      ) {
        sanitizedUpdates.projectGroupId = null
      }
    }
    if (sanitizedUpdates.projectGroupOrder === null) {
      delete repo.projectGroupOrder
      delete sanitizedUpdates.projectGroupOrder
    } else if (
      'projectGroupOrder' in sanitizedUpdates &&
      (typeof sanitizedUpdates.projectGroupOrder !== 'number' ||
        !Number.isFinite(sanitizedUpdates.projectGroupOrder))
    ) {
      delete sanitizedUpdates.projectGroupOrder
    }
    const externalWorktreeVisibilityLegacy =
      'externalWorktreeVisibility' in sanitizedUpdates &&
      repo.externalWorktreeVisibilityLegacy === undefined
        ? isLegacyRepoForExternalWorktreeVisibility(repo)
        : undefined
    // Delete explicit-undefined clear fields before assigning the sanitized patch.
    if (
      'issueSourcePreference' in sanitizedUpdates &&
      sanitizedUpdates.issueSourcePreference === undefined
    ) {
      delete repo.issueSourcePreference
      delete sanitizedUpdates.issueSourcePreference
    }
    if ('browserProfileId' in sanitizedUpdates && sanitizedUpdates.browserProfileId == null) {
      delete repo.browserProfileId
      delete sanitizedUpdates.browserProfileId
    }
    if ('markdownExcludedPaths' in sanitizedUpdates) {
      const paths = normalizeExcludePathPrefixes(sanitizedUpdates.markdownExcludedPaths)
      if (sanitizedUpdates.markdownExcludedPaths?.length === 0) {
        delete repo.markdownExcludedPaths
        delete sanitizedUpdates.markdownExcludedPaths
      } else if (paths.length === 0) {
        // Only an empty list clears; a list with no usable path must not erase the stored one.
        delete sanitizedUpdates.markdownExcludedPaths
      } else {
        sanitizedUpdates.markdownExcludedPaths = paths
      }
    }
    if ('ghAccount' in sanitizedUpdates && sanitizedUpdates.ghAccount == null) {
      delete repo.ghAccount
      delete sanitizedUpdates.ghAccount
    }
    if ('worktreeBasePath' in sanitizedUpdates && sanitizedUpdates.worktreeBasePath === undefined) {
      delete repo.worktreeBasePath
      delete sanitizedUpdates.worktreeBasePath
    }
    if ('worktreeBaseRef' in sanitizedUpdates && sanitizedUpdates.worktreeBaseRef === undefined) {
      delete repo.worktreeBaseRef
      delete sanitizedUpdates.worktreeBaseRef
    }
    if (
      'externalWorktreeVisibility' in sanitizedUpdates &&
      (sanitizedUpdates.externalWorktreeVisibility === undefined ||
        sanitizedUpdates.externalWorktreeVisibility === null)
    ) {
      delete repo.externalWorktreeVisibility
      repo.externalWorktreeVisibilityLegacy = false
      delete sanitizedUpdates.externalWorktreeVisibility
    }
    if (
      'agentWorktreeVisibility' in sanitizedUpdates &&
      sanitizedUpdates.agentWorktreeVisibility === null
    ) {
      delete repo.agentWorktreeVisibility
      delete sanitizedUpdates.agentWorktreeVisibility
    }
    if (
      'externalWorktreeVisibility' in sanitizedUpdates &&
      repo.externalWorktreeVisibilityLegacy === undefined
    ) {
      // Stamp legacy visibility safety once so later toggles retain it.
      repo.externalWorktreeVisibilityLegacy = externalWorktreeVisibilityLegacy
    }
    if (
      'externalWorktreeDiscoverySuppressedAt' in sanitizedUpdates &&
      (sanitizedUpdates.externalWorktreeDiscoverySuppressedAt === undefined ||
        sanitizedUpdates.externalWorktreeDiscoverySuppressedAt === null)
    ) {
      delete repo.externalWorktreeDiscoverySuppressedAt
      delete sanitizedUpdates.externalWorktreeDiscoverySuppressedAt
    }
    if ('hiddenAt' in sanitizedUpdates && sanitizedUpdates.hiddenAt == null) {
      delete repo.hiddenAt
      delete sanitizedUpdates.hiddenAt
    }
    if ('sourceControlAi' in sanitizedUpdates && sanitizedUpdates.sourceControlAi == null) {
      delete repo.sourceControlAi
      delete sanitizedUpdates.sourceControlAi
    } else if ('sourceControlAi' in sanitizedUpdates) {
      const normalizedSourceControlAi = normalizeRepoSourceControlAiOverrides(
        sanitizedUpdates.sourceControlAi
      )
      if (normalizedSourceControlAi === undefined) {
        delete sanitizedUpdates.sourceControlAi
      } else {
        sanitizedUpdates.sourceControlAi = normalizedSourceControlAi
      }
    }
    if (
      'workspaceCleanupPolicy' in sanitizedUpdates &&
      (sanitizedUpdates.workspaceCleanupPolicy === undefined ||
        sanitizedUpdates.workspaceCleanupPolicy === null)
    ) {
      delete repo.workspaceCleanupPolicy
      delete sanitizedUpdates.workspaceCleanupPolicy
    } else if ('workspaceCleanupPolicy' in sanitizedUpdates) {
      const workspaceCleanupPolicy = normalizeRepoWorkspaceCleanupPolicy(
        sanitizedUpdates.workspaceCleanupPolicy,
        repo.workspaceCleanupPolicy,
        this.operations.state.settings?.workspaceCleanupPolicy
      )
      if (workspaceCleanupPolicy === undefined) {
        delete sanitizedUpdates.workspaceCleanupPolicy
      } else {
        sanitizedUpdates.workspaceCleanupPolicy = workspaceCleanupPolicy
      }
    }
    if ('ghAccount' in updates) {
      // Rebind/unbind must invalidate credentials cached for the old account.
      invalidateGhAccountTokenCache(previousGhAccount)
      if (sanitizedUpdates.ghAccount) {
        invalidateGhAccountTokenCache(sanitizedUpdates.ghAccount)
      }
    }
    // The avatar's label also names the project, so it would keep an unlinked repo filed there.
    if (sanitizedUpdates.upstream === null && isGitHubAvatarOf(repo.repoIcon, repo.upstream)) {
      delete repo.repoIcon
    }
    Object.assign(repo, sanitizedUpdates)
    const preservesRoutingCatalog =
      getRepoExecutionHostId(repo) === previousExecutionHostId && repo.kind === previousKind
    this.bumpLocalWorktreeScanGeneration(repo.id)
    this.syncProjectHostSetupCompatibilityState()
    this.scheduleSave(preservesRoutingCatalog ? { preservesRoutingCatalog: true } : undefined)
    return this.hydrateRepo(repo)
  }
}
