import type { ResolvedWorktreeCatalog } from './catalog/resolved-worktree-catalog'
import type { RepoWorktreeScans } from './catalog/repo-worktree-scans'
import type { RuntimeResolvedWorktreeCache } from './catalog/runtime-resolved-worktree-cache'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import {
  type ResolvedWorktree,
  runtimePathsEqual,
  branchSelectorMatches
} from './catalog/runtime-worktree-path-identity'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ScopedWorktreeReads } from './catalog/scoped-worktree-row-resolution'
import {
  selectSingleWorktreeCandidate,
  filterWorktreesByHost,
  type WorkspaceSelectorOptions,
  type WorkspaceSelectorCandidate,
  folderCatalogOf,
  selectWorkspaceCandidate,
  folderCandidate,
  resolveKeyedFolderWorkspace,
  matchFolderWorkspaceRows,
  isWorkspaceSelectorNotFound,
  WORKSPACE_SELECTOR_NOT_FOUND
} from './catalog/workspace-selector-candidates'
import { outdateRowsMissingCheckout } from './catalog/missed-checkout-refresh'
import { resolveSshWorktreeIdFallback } from './catalog/resolved-worktree-row'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'
import { worktreeIdentityKey } from '#shared/worktree/id'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { resolveWorktreeHostRouting } from './catalog/worktree-launch-host-repo'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { storedNameMatcher } from '#shared/text/typed-name-normalization'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import type { Repo } from '#shared/repository/repo-types'
import {
  isFolderProject,
  matchProjectsBySelector,
  resolveProjectFolders
} from '#shared/bots/projects/bot-linked-projects'
import {
  type RuntimeRepoSelector,
  runtimeRepoSelectorText,
  runtimeRepoSelectorHostId
} from './catalog/runtime-repo-selector'
import { matchTypedOrRealPath } from './catalog/local-checkout-owner'

function matchesWorktreePath(
  worktree: Pick<ResolvedWorktree, 'path' | 'taskFolderRoot'>,
  targetPath: string
): boolean {
  if (runtimePathsEqual(worktree.path, targetPath)) {
    return true
  }
  const taskFolderRoot = worktree.taskFolderRoot?.trim()
  return Boolean(taskFolderRoot && runtimePathsEqual(taskFolderRoot, targetPath))
}

export type WorkspaceSelectorLookupHost = {
  getStore(): RuntimeStore | null
  validateExplicitWorktreeId(selector: string | undefined): string | null
  listResolvedWorktrees(): Promise<ResolvedWorktree[]>
}
/** Finds the worktree, folder workspace or repo a client's selector names. */
export class WorkspaceSelectorLookup {
  constructor(
    private readonly host: WorkspaceSelectorLookupHost,
    private readonly catalog: ResolvedWorktreeCatalog,
    private readonly scans: RepoWorktreeScans,
    private readonly cache: RuntimeResolvedWorktreeCache
  ) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  /** The repo-backed catalog only: project-group folder workspaces never match. Resolve a workspace with resolveWorkspace. */
  async resolveGitWorktree(
    selector: string,
    requiredHostId?: ExecutionHostId,
    /** One batch's owner-repo reads, shared by its lookups. */
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    return matchTypedOrRealPath(this.store, selector, requiredHostId, (typed, hostId) =>
      this.findGitWorktree(typed, hostId, reads)
    )
  }

  private async findGitWorktree(
    selector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    if (selector.startsWith('project:')) {
      return this.resolveFolderProjectWorkspace(selector.slice('project:'.length), requiredHostId)
    }
    try {
      return await this.lookUpGitWorktree(selector, requiredHostId, reads)
    } catch (error) {
      if (!isWorkspaceSelectorNotFound(error)) {
        throw error
      }
      const worktreeId = await outdateRowsMissingCheckout({
        selector,
        requiredHostId,
        repos: this.store?.getRepos() ?? [],
        peek: (repo) => this.scans.peekObservation(repo),
        onOutdated: () => this.cache.invalidateResolved()
      })
      // Read only the owning repo, without `reads`, whose rows predate the refresh.
      const found =
        worktreeId && (await this.catalog.resolveScopedId(worktreeId, LOCAL_EXECUTION_HOST_ID))
      if (!found) {
        throw error
      }
      return found
    }
  }

  private async lookUpGitWorktree(
    selector: string,
    requiredHostId?: ExecutionHostId,
    /** One batch's owner-repo reads, shared by its lookups. */
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    const explicitWorktreeId = this.host.validateExplicitWorktreeId(selector)
    // Only id selectors name a repo; scoping other selectors would hide fleet-wide ambiguity.
    if (explicitWorktreeId && !this.catalog.isFresh()) {
      const scoped = await this.catalog.resolveScopedId(explicitWorktreeId, requiredHostId, reads)
      if (scoped) {
        return scoped
      }
    }
    const allWorktrees = await this.host.listResolvedWorktrees()
    if (selector.startsWith('id:')) {
      const worktreeId = explicitWorktreeId ?? selector.slice(3)
      const indexed = this.cache.matchById(allWorktrees, worktreeId, requiredHostId)
      if (indexed !== null) {
        return selectSingleWorktreeCandidate(
          indexed.length
            ? indexed
            : resolveSshWorktreeIdFallback(this.store, worktreeId, requiredHostId, reads)
        )
      }
    }
    return this.matchWorktree(
      selector,
      filterWorktreesByHost(allWorktrees, requiredHostId),
      explicitWorktreeId,
      requiredHostId,
      reads
    )
  }

  matchWorktree(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.host.validateExplicitWorktreeId(selector),
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): ResolvedWorktree {
    return selectSingleWorktreeCandidate(
      this.matchWorktreeCandidates(selector, worktrees, explicitWorktreeId, requiredHostId, reads)
    )
  }

  /** Every repo-backed row the selector names; duplicate registrations of one checkout count once. */
  private matchWorktreeCandidates(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.host.validateExplicitWorktreeId(selector),
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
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
        candidates = resolveSshWorktreeIdFallback(this.store, worktreeId, requiredHostId, reads)
      }
    } else if (selector.startsWith('path:')) {
      const targetPath = selector.slice(5)
      candidates = worktrees.filter((worktree) => matchesWorktreePath(worktree, targetPath))
      if (candidates.length > 1) {
        const repos = this.store?.getRepos() ?? []
        const lookup = createRepoRowExecutionHostLookup(repos)
        const routes = candidates.map((worktree) =>
          resolveWorktreeHostRouting(repos, worktree, lookup)
        )
        const hostIds = new Set(
          routes.flatMap((route) => (route.kind === 'resolved' ? [route.hostId] : []))
        )
        const checkoutPaths = new Set(
          candidates.map((worktree) => normalizeRuntimePathForComparison(worktree.path))
        )
        // Why: duplicate registrations on one host describe one checkout; distinct checkouts,
        // identical paths on different hosts, or separate folder-project sessions at one path do not.
        if (
          routes.every(
            (route) => route.kind === 'resolved' && !(route.repo && isFolderRepo(route.repo))
          ) &&
          hostIds.size === 1 &&
          checkoutPaths.size === 1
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
          matchesWorktreePath(worktree, selector) ||
          branchSelectorMatches(worktree.branch, selector)
      )
    }
    return candidates
  }

  /** The one runtime matcher for worktrees and folder workspaces (see WorkspaceSelectorOptions). */
  async resolveWorkspace(
    selector: string,
    options: WorkspaceSelectorOptions = {}
  ): Promise<WorkspaceSelectorCandidate> {
    return matchTypedOrRealPath(this.store, selector, options.requiredHostId, (typed, hostId) =>
      this.findWorkspace(typed, { ...options, requiredHostId: hostId })
    )
  }

  private async findWorkspace(
    selector: string,
    options: WorkspaceSelectorOptions
  ): Promise<WorkspaceSelectorCandidate> {
    const folderId = folderIdOfSelector(selector)
    const { requiredHostId } = options
    if (folderId === undefined && !options.matchFolders) {
      return {
        kind: 'worktree',
        worktree: await this.findGitWorktree(selector, requiredHostId)
      }
    }
    const catalog = folderCatalogOf(this.store)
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
        worktree: await this.findGitWorktree(selector, requiredHostId)
      }
    }
    const worktrees = this.matchWorktreeCandidates(
      selector,
      (await this.host.listResolvedWorktrees()).filter((row) => onHost(row.hostId)),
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

  /** `project:<id-or-name>`: the existing folder workspace of one registered Folder Project. */
  private async resolveFolderProjectWorkspace(
    wanted: string,
    requiredHostId?: ExecutionHostId
  ): Promise<ResolvedWorktree> {
    const store = this.store
    if (!store) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    const projects = store.getProjects()
    const repos = store.getRepos()
    const matches = matchProjectsBySelector(wanted, projects)
    if (matches.length === 0) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    if (matches.length > 1) {
      throw new Error(
        `More than one project matches "project:${wanted}". Use the project id with project:<id>.`
      )
    }
    const project = matches[0]!
    if (!isFolderProject(project, repos)) {
      throw new Error(
        `Project ${project.displayName} is not a Folder Project. Use project:<name> only for registered Folder Projects.`
      )
    }
    const folders = resolveProjectFolders(
      project,
      {
        projects,
        repos,
        projectHostSetups: store.getProjectHostSetups?.() ?? []
      },
      requiredHostId
    )
    if (folders.length === 0) {
      throw new Error(
        `Folder Project ${project.displayName} has no folders registered on this computer.`
      )
    }
    if (folders.length > 1) {
      const choices = folders
        .map((folder) =>
          folder.workspaceSelector
            ? `  ${folder.displayName}: --worktree ${folder.workspaceSelector}`
            : `  ${folder.displayName}: ${folder.path} (no reusable folder workspace)`
        )
        .join('\n')
      throw new Error(
        `Folder Project ${project.displayName} has more than one folder. Pass one of:\n${choices}`
      )
    }
    const folder = folders[0]!
    if (!folder.workspaceSelector) {
      throw new Error(
        `Folder Project ${project.displayName} has no reusable folder workspace on this computer.`
      )
    }
    return this.resolveGitWorktree(folder.workspaceSelector, requiredHostId)
  }

  // Reuse the selector grammar when narrowing connection scope so matching cannot diverge.
  selectRepos(selector: string): Repo[] {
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

  async resolveRepo(selector: RuntimeRepoSelector): Promise<Repo> {
    if (!this.store) {
      throw new Error('repo_not_found')
    }
    return matchTypedOrRealPath(
      this.store,
      runtimeRepoSelectorText(selector),
      runtimeRepoSelectorHostId(selector),
      async (typed, hostId) => this.findRegisteredRepo(typed, hostId)
    )
  }

  /** Matches stored paths only, never a link to one. */
  findRegisteredRepo(selector: string, hostId?: ExecutionHostId): Repo {
    const matches = this.selectRepos(selector)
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
}
