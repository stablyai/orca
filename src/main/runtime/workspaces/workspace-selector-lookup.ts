import type { ResolvedWorktreeCatalog } from './catalog/resolved-worktree-catalog'
import type { RepoWorktreeScans } from './catalog/repo-worktree-scans'
import type { RuntimeResolvedWorktreeCache } from './catalog/runtime-resolved-worktree-cache'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import {
  type ResolvedWorktree,
  branchSelectorMatches
} from './catalog/runtime-worktree-path-identity'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  isRepoOnCatalogHost
} from '#shared/execution-host/execution-host'
import type { ScopedWorktreeReads } from './catalog/scoped-worktree-row-resolution'
import {
  selectSingleWorktreeCandidate,
  filterWorktreesByHost,
  type WorkspaceSelectorOptions,
  type WorkspaceSelectorCandidate,
  type FolderCatalog,
  folderCatalogOf,
  selectWorkspaceCandidate,
  folderCandidate,
  deriveFolderWorkspaceHost,
  resolveKeyedFolderWorkspace,
  matchFolderWorkspaceRows,
  isWorkspaceSelectorNotFound
} from './catalog/workspace-selector-candidates'
import { outdateRowsMissingCheckout } from './catalog/missed-checkout-refresh'
import { resolveSshWorktreeIdFallback } from './catalog/resolved-worktree-row'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'
import { worktreeIdentityKey } from '#shared/worktree/id'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { resolveWorktreeHostRouting } from './catalog/worktree-launch-host-repo'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { storedNameMatcher } from '#shared/text/typed-name-normalization'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import type { Repo } from '#shared/repository/repo-types'
import {
  type RuntimeRepoSelector,
  runtimeRepoSelectorText,
  runtimeRepoSelectorHostId
} from './catalog/runtime-repo-selector'
import { rowsAtSelectorRealPath, selectorRowPathEquals } from './catalog/selector-path-alias'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'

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

  async matchWorktree(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.host.validateExplicitWorktreeId(selector),
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    return selectSingleWorktreeCandidate(
      await this.matchWorktreeCandidates(
        selector,
        worktrees,
        explicitWorktreeId,
        requiredHostId,
        reads
      )
    )
  }

  /** Every repo-backed row the selector names; duplicate registrations of one checkout count once.
   *  `aliasFallback: false` returns only exact matches, so a caller can prefer another kind's
   *  exact match over this kind's alias match before running the fallback itself. */
  private async matchWorktreeCandidates(
    selector: string,
    worktrees: ResolvedWorktree[],
    explicitWorktreeId = this.host.validateExplicitWorktreeId(selector),
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads,
    options?: { aliasFallback?: boolean }
  ): Promise<ResolvedWorktree[]> {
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
      candidates = await this.matchWorktreesByPath(
        worktrees,
        selector.slice(5),
        options?.aliasFallback !== false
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
          selectorRowPathEquals(
            worktree.path,
            selector,
            worktree.hostId === LOCAL_EXECUTION_HOST_ID
          ) ||
          branchSelectorMatches(worktree.branch, selector)
      )
      if (candidates.length === 0 && options?.aliasFallback !== false) {
        // A bare absolute path is the path: selector by another spelling, so it falls back the same.
        candidates = await rowsAtSelectorRealPath(
          worktrees,
          selector,
          (worktree) => worktree.path,
          (worktree) => worktree.hostId === LOCAL_EXECUTION_HOST_ID
        )
      }
    }
    return candidates
  }

  /** path: rows by exact comparison key; on a miss, local rows resolve symlink aliases, so a
   *  checkout registered by its physical spelling answers the alias the user typed. The exact
   *  filter folds the darwin alias only for rows this machine owns; other hosts' rows compare
   *  lexically, because on the host that owns them the two spellings are distinct directories. */
  private async matchWorktreesByPath(
    worktrees: ResolvedWorktree[],
    selectorPath: string,
    aliasFallback = true
  ): Promise<ResolvedWorktree[]> {
    const exact = worktrees.filter((worktree) =>
      selectorRowPathEquals(
        worktree.path,
        selectorPath,
        worktree.hostId === LOCAL_EXECUTION_HOST_ID
      )
    )
    return exact.length > 0 || !aliasFallback
      ? exact
      : rowsAtSelectorRealPath(
          worktrees,
          selectorPath,
          (worktree) => worktree.path,
          (worktree) => worktree.hostId === LOCAL_EXECUTION_HOST_ID
        )
  }

  /** The one runtime matcher for worktrees and folder workspaces (see WorkspaceSelectorOptions). */
  async resolveWorkspace(
    selector: string,
    options: WorkspaceSelectorOptions = {}
  ): Promise<WorkspaceSelectorCandidate> {
    const folderId = folderIdOfSelector(selector)
    const { requiredHostId } = options
    if (folderId === undefined && !options.matchFolders) {
      return {
        kind: 'worktree',
        worktree: await this.resolveGitWorktree(selector, requiredHostId)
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
    const allWorktrees = (await this.host.listResolvedWorktrees()).filter((row) =>
      onHost(row.hostId)
    )
    // Exact matches across both kinds first: an alias match in one kind must not turn the other
    // kind's exact match into an ambiguity refusal (a worktree at /physical with a folder
    // workspace aliased onto it). Only when neither kind matched exactly do aliases run for both.
    let folderRows = options.matchFolders
      ? await this.matchFoldersByPath(selector, catalog, { aliasFallback: false })
      : []
    let worktrees = await this.matchWorktreeCandidates(
      selector,
      allWorktrees,
      undefined,
      requiredHostId,
      undefined,
      { aliasFallback: false }
    )
    if (folderRows.length === 0 && worktrees.length === 0) {
      folderRows = options.matchFolders ? await this.matchFoldersByPath(selector, catalog) : []
      worktrees = await this.matchWorktreeCandidates(
        selector,
        allWorktrees,
        undefined,
        requiredHostId
      )
    }
    const folders = folderRows
      .map((folder) => folderCandidate(catalog, folder))
      .filter((candidate) => onHost(candidate.hostId))
    if (folders.length === 0) {
      return {
        kind: 'worktree',
        worktree: await this.resolveGitWorktree(selector, requiredHostId)
      }
    }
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

  /** path: folder rows by exact comparison key; on a miss, local folders resolve symlink aliases,
   *  so a folder registered by one spelling answers another. `aliasFallback: false` returns the
   *  exact rows only. */
  private async matchFoldersByPath(
    selector: string,
    catalog: FolderCatalog,
    options: { aliasFallback?: boolean } = {}
  ): Promise<FolderWorkspace[]> {
    const exact = matchFolderWorkspaceRows(selector, catalog.folderWorkspaces, (folder) =>
      Boolean(deriveFolderWorkspaceHost(catalog, folder)?.hostId === LOCAL_EXECUTION_HOST_ID)
    )
    if (exact.length > 0 || !selector.startsWith('path:') || options.aliasFallback === false) {
      return exact
    }
    return rowsAtSelectorRealPath(
      catalog.folderWorkspaces,
      selector.slice('path:'.length),
      (folder) => folder.folderPath,
      (folder) => deriveFolderWorkspaceHost(catalog, folder)?.hostId === LOCAL_EXECUTION_HOST_ID
    )
  }

  // Reuse the selector grammar when narrowing connection scope so matching cannot diverge.
  async selectRepos(selector: string): Promise<Repo[]> {
    const repos = this.store?.getRepos() ?? []
    if (selector.startsWith('id:')) {
      return repos.filter((repo) => repo.id === selector.slice(3))
    }
    if (selector.startsWith('path:')) {
      return this.selectReposByPath(repos, selector.slice(5))
    }
    if (selector.startsWith('name:')) {
      const matchesName = storedNameMatcher(selector.slice(5))
      return repos.filter((repo) => matchesName(repo.displayName))
    }
    const matchesName = storedNameMatcher(selector)
    const exact = repos.filter(
      (repo) =>
        repo.id === selector ||
        selectorRowPathEquals(repo.path, selector, isRepoOnCatalogHost(repo)) ||
        matchesName(repo.displayName)
    )
    // The exact filter above already ran, so a bare absolute path only needs the alias fallback.
    return exact.length > 0
      ? exact
      : rowsAtSelectorRealPath(repos, selector, (repo) => repo.path, isRepoOnCatalogHost)
  }

  /** path: repo rows by exact comparison key; on a miss, local rows resolve symlink aliases, so a
   *  repo registered at its git-reported physical spelling answers the alias the user typed. */
  private async selectReposByPath(repos: Repo[], selectorPath: string): Promise<Repo[]> {
    const exact = repos.filter((repo) =>
      selectorRowPathEquals(repo.path, selectorPath, isRepoOnCatalogHost(repo))
    )
    return exact.length > 0
      ? exact
      : rowsAtSelectorRealPath(repos, selectorPath, (repo) => repo.path, isRepoOnCatalogHost)
  }

  async resolveRepo(selector: RuntimeRepoSelector): Promise<Repo> {
    if (!this.store) {
      throw new Error('repo_not_found')
    }
    const matches = await this.selectRepos(runtimeRepoSelectorText(selector))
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
}
