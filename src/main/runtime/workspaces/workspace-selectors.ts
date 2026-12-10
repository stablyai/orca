import { splitWorktreeIdForFilesystem, worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  type ResolvedWorktree,
  branchSelectorMatches,
  runtimePathsEqual
} from './catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  runtimeRepoSelectorHostId,
  runtimeRepoSelectorText,
  type RuntimeRepoSelector
} from './catalog/runtime-repo-selector'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeWorkspaceCatalog } from './catalog/workspace-catalog'
import type { ScopedWorktreeReads } from './catalog/scoped-worktree-row-resolution'
import { resolveWorktreeMetaOwner } from '../../persistence/host-qualified-worktree-meta'
import { resolvedWorktreeForHost, resolvedWorktreeRow } from './catalog/resolved-worktree-row'
import { resolveWorktreeHostRouting } from './catalog/worktree-launch-host-repo'
import {
  createRepoRowExecutionHostLookup,
  type RepoRowExecutionHostLookup
} from '../../../shared/execution-host/worktree-execution-host-resolution'
import { RuntimeProjectLaunchContext } from './startup/runtime-project-launch-context'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { storedNameMatcher } from '../../../shared/text/typed-name-normalization'
import { worktreeMetaIdentityKey } from '../../../shared/worktree/identity'
import {
  filterWorktreesByHost,
  folderCandidate,
  folderCatalogOf,
  matchFolderWorkspaceRows,
  resolveKeyedFolderWorkspace,
  selectSingleWorktreeCandidate,
  selectWorkspaceCandidate,
  type WorkspaceSelectorCandidate,
  type WorkspaceSelectorOptions
} from './catalog/workspace-selector-candidates'
export abstract class RuntimeWorkspaceSelectors extends RuntimeProjectLaunchContext {
  protected abstract hasFreshResolvedWorktreeCache(
    ...args: Parameters<RuntimeWorkspaceCatalog['hasFreshResolvedWorktreeCache']>
  ): ReturnType<RuntimeWorkspaceCatalog['hasFreshResolvedWorktreeCache']>

  protected abstract resolveExplicitWorktreeIdScoped(
    ...args: Parameters<RuntimeWorkspaceCatalog['resolveExplicitWorktreeIdScoped']>
  ): ReturnType<RuntimeWorkspaceCatalog['resolveExplicitWorktreeIdScoped']>

  protected abstract listResolvedWorktrees(
    ...args: Parameters<RuntimeWorkspaceCatalog['listResolvedWorktrees']>
  ): ReturnType<RuntimeWorkspaceCatalog['listResolvedWorktrees']>

  /** The repo-backed catalog only: project-group folder workspaces never match. Resolve a workspace with resolveWorkspaceSelector. */
  protected async resolveGitWorktreeSelector(
    selector: string,
    requiredHostId?: ExecutionHostId,
    /** One batch's owner-repo reads, shared by its lookups. */
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    const explicitWorktreeId = this.getValidatedExplicitWorktreeIdSelector(selector)
    // Only id selectors name a repo; scoping other selectors would hide fleet-wide ambiguity.
    if (explicitWorktreeId && !this.hasFreshResolvedWorktreeCache()) {
      const scoped = await (reads
        ? this.resolveExplicitWorktreeIdScoped(explicitWorktreeId, requiredHostId, reads)
        : requiredHostId === undefined
          ? this.resolveExplicitWorktreeIdScoped(explicitWorktreeId)
          : this.resolveExplicitWorktreeIdScoped(explicitWorktreeId, requiredHostId))
      if (scoped) {
        return scoped
      }
    }
    const allWorktrees = await this.listResolvedWorktrees()
    if (selector.startsWith('id:')) {
      const worktreeId = explicitWorktreeId ?? selector.slice(3)
      const indexed = this.resolvedWorktrees.matchById(allWorktrees, worktreeId, requiredHostId)
      if (indexed !== null) {
        const candidates = indexed.length ? indexed : this.sshIdFallback(worktreeId, requiredHostId)
        return selectSingleWorktreeCandidate(candidates)
      }
    }
    return this.matchWorktreeSelector(
      selector,
      filterWorktreesByHost(allWorktrees, requiredHostId),
      explicitWorktreeId,
      requiredHostId
    )
  }

  private sshIdFallback(id: string, requiredHostId?: ExecutionHostId): ResolvedWorktree[] {
    if (requiredHostId !== undefined || !this.store || !splitWorktreeIdForFilesystem(id)) {
      return []
    }
    const owner = resolveWorktreeMetaOwner(this.store, id)
    const fallback =
      owner && getSshTargetIdForExecutionHost(owner.hostId) && this.store.getWorktreeMeta(id)
        ? this.buildResolvedWorktreeFromId(id)
        : null
    return fallback ? [fallback] : []
  }

  protected matchWorktreeSelector(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.getValidatedExplicitWorktreeIdSelector(selector),
    requiredHostId?: ExecutionHostId
  ): ResolvedWorktree {
    return selectSingleWorktreeCandidate(
      this.matchWorktreeCandidates(selector, worktrees, explicitWorktreeId, requiredHostId)
    )
  }

  /** Every repo-backed row the selector names; duplicate registrations of one checkout count once. */
  protected matchWorktreeCandidates(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.getValidatedExplicitWorktreeIdSelector(selector),
    requiredHostId?: ExecutionHostId
  ): ResolvedWorktree[] {
    let candidates: ResolvedWorktree[]

    if (selector === 'active') {
      return []
    }

    if (selector.startsWith('identity:')) {
      const identityKey = selector.slice('identity:'.length)
      // Folder rows, and rows whose metadata lacked a stamped host, carry no identity; derive it as the reference catalog does
      candidates = worktrees.filter(
        (worktree) =>
          (worktree.identity?.key ?? worktreeMetaIdentityKey(worktree.id, worktree)) === identityKey
      )
    } else if (selector.startsWith('id:')) {
      const worktreeId = explicitWorktreeId ?? selector.slice(3)
      candidates = worktrees.filter((worktree) => worktree.id === worktreeId)
      if (candidates.length === 0) {
        const comparisonKey = worktreeIdentityKey(worktreeId)
        candidates = worktrees.filter((w) => worktreeIdentityKey(w.id) === comparisonKey)
      }
      if (candidates.length === 0) {
        candidates = this.sshIdFallback(worktreeId, requiredHostId)
      }
    } else if (selector.startsWith('path:')) {
      candidates = worktrees.filter((worktree) =>
        runtimePathsEqual(worktree.path, selector.slice(5))
      )
      if (candidates.length > 1) {
        const repos = this.store?.getRepos() ?? []
        const lookup = createRepoRowExecutionHostLookup(repos)
        const routes = candidates.map((worktree) =>
          resolveWorktreeHostRouting(repos, worktree, lookup)
        )
        const hostIds = new Set(
          routes.flatMap((route) => (route.kind === 'resolved' ? [route.hostId] : []))
        )
        // Why: duplicate registrations on one host describe one checkout; identical paths on different
        // hosts, or separate folder-project sessions at one path, do not.
        if (
          routes.every(
            (route) => route.kind === 'resolved' && !(route.repo && isFolderRepo(route.repo))
          ) &&
          hostIds.size === 1
        ) {
          candidates = [candidates[0]]
        }
      }
    } else if (selector.startsWith('branch:')) {
      const branchSelector = selector.slice(7)
      candidates = worktrees.filter((worktree) =>
        branchSelectorMatches(worktree.branch, branchSelector)
      )
    } else if (selector.startsWith('name:')) {
      // Case-sensitive (Unicode form aside) so duplicate names hit the same ambiguity path as other selectors.
      const matchesName = storedNameMatcher(selector.slice(5))
      candidates = worktrees.filter((worktree) => matchesName(worktree.displayName))
    } else if (selector.startsWith('issue:')) {
      candidates = worktrees.filter(
        (worktree) =>
          worktree.linkedIssue !== null && String(worktree.linkedIssue) === selector.slice(6)
      )
    } else {
      candidates = worktrees.filter(
        (worktree) =>
          worktree.id === selector ||
          runtimePathsEqual(worktree.path, selector) ||
          branchSelectorMatches(worktree.branch, selector)
      )
    }
    return candidates
  }

  /** The one runtime matcher for worktrees and folder workspaces (see WorkspaceSelectorOptions). */
  protected async resolveWorkspaceCandidate(
    selector: string,
    options: WorkspaceSelectorOptions = {}
  ): Promise<WorkspaceSelectorCandidate> {
    const folderId = folderIdOfSelector(selector)
    const { requiredHostId } = options
    if (folderId === undefined && !options.matchFolders) {
      return {
        kind: 'worktree',
        worktree: await this.resolveGitWorktreeSelector(selector, requiredHostId)
      }
    }
    const catalog = folderCatalogOf(this.store, folderId)
    if (folderId !== undefined && options.anyFolderHost) {
      const row = catalog.folderWorkspaces.find((folder) => folder.id === folderId)
      return selectWorkspaceCandidate(selector, row ? [folderCandidate(catalog, row)] : [], catalog)
    }
    const keyed = resolveKeyedFolderWorkspace(catalog, selector, requiredHostId)
    if (keyed) {
      return { kind: 'folder', folder: keyed, hostId: keyed.executionHostId ?? null }
    }
    const onHost = (hostId: string | null | undefined) =>
      requiredHostId === undefined || hostId === requiredHostId
    const folders = (
      options.matchFolders ? matchFolderWorkspaceRows(selector, catalog.folderWorkspaces) : []
    )
      .map((folder) => folderCandidate(catalog, folder))
      .filter((candidate) => onHost(candidate.hostId))
    if (folders.length === 0) {
      return {
        kind: 'worktree',
        worktree: await this.resolveGitWorktreeSelector(selector, requiredHostId)
      }
    }
    const worktrees = this.matchWorktreeCandidates(
      selector,
      (await this.listResolvedWorktrees()).filter((row) => onHost(row.hostId)),
      undefined,
      requiredHostId
    )
    const candidate = selectWorkspaceCandidate(
      selector,
      [...worktrees.map((worktree) => ({ kind: 'worktree' as const, worktree })), ...folders],
      catalog
    )
    if (candidate.kind === 'folder' && candidate.hostId === null && !options.anyFolderHost) {
      // Like folder:<id>: a folder spanning hosts has no one place to open.
      throw new Error('selector_ambiguous')
    }
    return candidate
  }

  // Reuse the selector grammar when narrowing connection scope so matching cannot diverge.
  protected selectReposBySelector(selector: string): Repo[] {
    const repos = this.store?.getRepos() ?? []
    if (selector.startsWith('id:')) {
      return repos.filter((repo) => repo.id === selector.slice(3))
    }
    if (selector.startsWith('path:')) {
      return repos.filter((repo) => runtimePathsEqual(repo.path, selector.slice(5)))
    }
    if (selector.startsWith('name:')) {
      const matchesName = storedNameMatcher(selector.slice(5))
      return repos.filter((repo) => matchesName(repo.displayName))
    }
    const matchesName = storedNameMatcher(selector)
    return repos.filter(
      (repo) =>
        repo.id === selector ||
        runtimePathsEqual(repo.path, selector) ||
        matchesName(repo.displayName)
    )
  }

  protected async resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo> {
    if (!this.store) {
      throw new Error('repo_not_found')
    }
    const matches = this.selectReposBySelector(runtimeRepoSelectorText(selector))
    const hostId = runtimeRepoSelectorHostId(selector)
    const candidates = hostId
      ? matches.filter((repo) => getRepoExecutionHostId(repo) === hostId)
      : matches

    if (candidates.length === 1) {
      return candidates[0]
    }
    if (candidates.length > 1) {
      throw new Error('selector_ambiguous')
    }
    throw new Error('repo_not_found')
  }

  requireStore(): RuntimeStore {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return this.store
  }

  protected buildResolvedWorktreeFromId(
    worktreeId: string,
    knownRepos?: RepoRowExecutionHostLookup<Repo>
  ): ResolvedWorktree | null {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed?.repoId || !parsed.worktreePath) {
      return null
    }
    // After the parse: floating and folder ids have no repo, and their polls must not index every repo.
    const repos = knownRepos ?? createRepoRowExecutionHostLookup(this.store?.getRepos() ?? [])
    const owner = this.store && resolveWorktreeMetaOwner(this.store, worktreeId, repos)
    if (!owner) {
      return null
    }
    return resolvedWorktreeRow(
      worktreeId,
      owner.hostId,
      repos.byHost(parsed.repoId, owner.hostId),
      this.store?.getWorktreeMeta(worktreeId)
    )
  }

  /** One known place's row from its own host's records: the repo registered there (keyed) and
   *  that host's metadata. Null when no repo is registered on that host. */
  protected buildResolvedWorktreeForHost(
    worktreeId: string,
    hostId: ExecutionHostId
  ): ResolvedWorktree | null {
    return this.store ? resolvedWorktreeForHost(this.store, worktreeId, hostId) : null
  }
}
