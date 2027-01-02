import { composeWorktreeId } from '#shared/worktree/id'
import { readRuntimeListingMetadata, readRuntimeWorktreeMetadata } from './runtime-listing-metadata'
import type { RuntimeManagedWorktreeQueryDependencies } from './runtime-managed-worktree-query-dependencies'
import { resolveWorktreeHostRouting } from './worktree-launch-host-repo'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { buildRuntimeWorktreeVisibilityMatchers } from './runtime-worktree-visibility'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import type {
  DetectedWorktreeListResult,
  Worktree,
  WorktreeOwnership
} from '../../../../shared/worktree/types'
import {
  runtimeHiddenHostIds,
  runtimeHiddenRepos,
  withoutHiddenHosts
} from './runtime-visible-catalog'
import { localWorktreeCatalogVersionAt } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { peekSelectedCheckoutCanonicalPath } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeWorktreeListResult } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { buildWorktreeListingPage, listingKnownHostIds } from './worktree-listing-host-scope'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  applyMetadataFallbackVisibility,
  buildKnownOrcaWorkspaceLayouts,
  toDetectedWorktree
} from '../../../../shared/worktree/visibility/ownership'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import { isForgottenWorktreePath } from '../../../../shared/worktree/visibility/external-worktree-inbox'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources,
  type WorktreeVisibilitySourceMatcher
} from '../../../../shared/worktree/visibility/visibility-sources'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import {
  keptUnlistedLineageIds,
  keptUnlistedWorktreeIds
} from '../../../workspaces/removal/kept-unlisted-worktrees'
import { pruneLineageForMissingRepoWorktrees } from '../../../workspaces/catalog/worktree-lineage-pruning'
import {
  canPruneAuthoritativeLocalMetadata,
  pruneMetadataMissingFromAuthoritativeLocalScan
} from '../../../workspaces/catalog/authoritative-local-worktree-metadata-pruning'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import { scanRuntimeWorktreesUntilNotOvertaken } from './runtime-witnessed-worktree-scan'
import { listDetectedRuntimeFolderWorkspaces } from './runtime-worktree-filesystem'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { OvertakenWorktreeRelist } from '../../../workspaces/catalog/overtaken-worktree-relist'
import {
  getRetiredNameRegistryForRepo,
  hasRetiredNameRegistryStore
} from '../../../workspaces/removal/retirement/worktree-name-retirement'

export class RuntimeManagedWorktreeQueries {
  private readonly overtakenRelist = new OvertakenWorktreeRelist((repoId) =>
    // Dropping the scans here would let this announcement overtake the listing it asks for.
    this.deps.events().notifyWorktreesChanged(repoId, { invalidateGitScans: false })
  )

  constructor(private readonly deps: RuntimeManagedWorktreeQueryDependencies) {}

  async list(
    repoSelector: string | undefined,
    limit: number,
    defaultsSupported = true
  ): Promise<RuntimeWorktreeListResult> {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    // Resolve the scope first: a one-repo query scans that repo, not the whole fleet.
    const scopedRepo = repoSelector ? await this.deps.resolveRepo(repoSelector) : null
    const resolved = await this.deps.listResolved(scopedRepo ?? undefined)
    const repos = this.deps.getStore()?.getRepos() ?? []
    const repoLookup = createRepoRowExecutionHostLookup(repos)
    const matchers = buildRuntimeWorktreeVisibilityMatchers(
      repos,
      resolved,
      this.visibilityDefaults(defaultsSupported)
    )
    const hiddenRepos = runtimeHiddenRepos(this.deps.getStore())
    const canonicalPathByRepoHost = new Map<string, string | undefined>()
    const worktrees = resolved.filter((worktree) => {
      const routing = resolveWorktreeHostRouting(repos, worktree, repoLookup)
      if (hiddenRepos.hasWorktree(worktree) || routing.kind === 'ambiguous') {
        return false
      }
      if (routing.kind !== 'resolved' || !routing.repo) {
        return !scopedRepo
      }
      if (
        scopedRepo &&
        (worktree.repoId !== scopedRepo.id || routing.hostId !== getRepoExecutionHostId(scopedRepo))
      ) {
        return false
      }
      const repoHostIdentity = getRepoHostIdentityForParts(worktree.repoId, routing.hostId)
      if (!canonicalPathByRepoHost.has(repoHostIdentity)) {
        canonicalPathByRepoHost.set(
          repoHostIdentity,
          peekSelectedCheckoutCanonicalPath(routing.repo)
        )
      }
      return this.toDetected(routing.repo, worktree, {
        matcher: matchers.get(repoHostIdentity),
        defaultsSupported,
        repoOwnerCount: repoLookup.rowsFor(routing.repo.id).length,
        selectedCheckoutCanonicalPath: canonicalPathByRepoHost.get(repoHostIdentity)
      }).visible
    })
    // Scoped reads must name requested hosts even without rows; hidden retained repos must never reenter scope.
    const knownHostIds = withoutHiddenHosts(
      listingKnownHostIds(scopedRepo, () => this.deps.listKnownHostIds()),
      runtimeHiddenHostIds(this.deps.getStore())
    )
    const page = buildWorktreeListingPage(worktrees, limit, knownHostIds)
    return {
      ...page,
      worktrees: page.worktrees.map((worktree) => ({
        ...worktree,
        linkedItems: getWorkspaceAttachments(worktree)
      }))
    }
  }

  resolveRepoForConnection(selector: string, connectionId?: string | null): Promise<Repo> {
    if (connectionId === undefined) {
      return this.deps.resolveRepo(selector)
    }
    const wanted = connectionId?.trim() || null
    const matches = this.deps
      .selectRepos(selector)
      .filter((repo) => (repo.connectionId?.trim() || null) === wanted)
    if (matches.length !== 1) {
      throw new Error(matches.length > 1 ? 'selector_ambiguous' : 'repo_not_found')
    }
    return Promise.resolve(matches[0])
  }

  async listDetected(
    repo: Repo,
    defaultsSupported = true,
    acceptRepoCatalogKind = true
  ): Promise<DetectedWorktreeListResult> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const settings = store.getSettings()
    const visibilityDefaults = this.visibilityDefaults(defaultsSupported)
    const visibilitySettings = { ...settings, worktreeVisibilityDefaults: visibilityDefaults }
    if (isFolderRepo(repo)) {
      return listDetectedRuntimeFolderWorkspaces(
        store,
        repo,
        visibilityDefaults,
        acceptRepoCatalogKind,
        (worktree, matcher, meta) =>
          this.toDetected(repo, worktree, {
            matcher,
            defaultsSupported,
            settingsOverride: visibilitySettings,
            providedMeta: meta
          })
      )
    }
    const scan = await scanRuntimeWorktreesUntilNotOvertaken(store, repo, this.deps.scanRepo)
    // Publish overtaken scans as non-authoritative: throwing would drop client rows. Prune nothing; clients list again once the repo is quiet.
    if (scan.ok && !scan.superseded && scan.authorityCurrent()) {
      // Headless hosts lack ipcMain listings; runtime must sweep its own metadata too (#17776).
      if (scan.metadataPruneExpectation && canPruneAuthoritativeLocalMetadata(store)) {
        await pruneMetadataMissingFromAuthoritativeLocalScan({
          store,
          repo,
          gitWorktrees: scan.worktrees,
          scan: scan.metadataPruneExpectation,
          scanGeneration: scan.scanGeneration,
          isCallerCurrent: scan.authorityCurrent
        })
      }
      const keptLineageIds = scan.lineagePrune
        ? await keptUnlistedLineageIds(store, repo, scan.worktrees)
        : []
      if (scan.lineagePrune && scan.authorityCurrent()) {
        pruneLineageForMissingRepoWorktrees(store, repo, scan.worktrees, {
          ...scan.lineagePrune,
          preservedMetadataCandidateIds: new Set(keptLineageIds)
        })
      }
    }
    const keptWorktreeIds =
      scan.ok && !scan.superseded && scan.authorityCurrent()
        ? await keptUnlistedWorktreeIds(store, repo, scan.worktrees)
        : []
    const matcher = createWorktreeVisibilitySourceMatcher(
      [repo.path, ...scan.worktrees.map((worktree) => worktree.path)],
      resolveCustomWorktreeVisibilitySources(repo, visibilityDefaults),
      resolveConfiguredWorktreeBasePaths(repo)
    )
    const expectedHostId = getRepoExecutionHostId(repo)
    const listed = readRuntimeListingMetadata(store, repo, scan)
    const repoOwnerCount = listed.repoOwnerCount
    const selectedCheckoutCanonicalPath =
      scan.selectedCheckoutCanonicalPath ?? peekSelectedCheckoutCanonicalPath(repo)
    const detected = scan.worktrees.map((gitWorktree) => {
      const id = composeWorktreeId(repo.id, gitWorktree.path)
      const meta = readWorktreeMetaForHost(store, id, expectedHostId) ?? listed.ownedMeta(id)
      const worktree = {
        ...mergeWorktree(repo.id, gitWorktree, meta, repo.displayName),
        hostId: repoOwnerCount === 1 ? (meta?.hostId ?? expectedHostId) : expectedHostId
      }
      const result = this.toDetected(repo, worktree, {
        matcher,
        defaultsSupported,
        settingsOverride: visibilitySettings,
        providedMeta: meta ?? null,
        selectedCheckoutCanonicalPath
      })
      return scan.ok ? result : applyMetadataFallbackVisibility(result)
    })
    const authoritative = scan.ok && !scan.superseded && scan.authorityCurrent()
    if (authoritative) {
      this.overtakenRelist.listed(repo.id)
    } else if (scan.ok || scan.overtaken) {
      this.overtakenRelist.overtaken(repo.id)
    }
    return {
      repoId: repo.id,
      repoKind: 'git',
      authoritative,
      source: scan.ok ? 'git' : 'metadata-fallback',
      workspaceMetadata: listed.workspaceMetadata,
      // Stamp the scan's starting generation: that is the catalog its rows describe.
      catalogVersion: localWorktreeCatalogVersionAt(scan.scanGeneration),
      worktrees: projectWorktreeLineageWithHostPeers(store, repo, detected),
      ...(authoritative && keptWorktreeIds.length > 0 ? { keptWorktreeIds } : {})
    }
  }

  isVisible(
    worktree: Worktree,
    matcher?: WorktreeVisibilitySourceMatcher,
    defaultsSupported = true,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>,
    repoLookup = createRepoRowExecutionHostLookup(this.deps.getStore()?.getRepos() ?? [])
  ): boolean {
    return this.detectVisibility(worktree, matcher, defaultsSupported, settingsOverride, repoLookup)
      .visible
  }

  detectVisibility(
    worktree: Worktree,
    matcher?: WorktreeVisibilitySourceMatcher,
    defaultsSupported = true,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>,
    repoLookup = createRepoRowExecutionHostLookup(this.deps.getStore()?.getRepos() ?? [])
  ): { visible: boolean; ownership: WorktreeOwnership; forgotten: boolean } {
    const routing = resolveWorktreeHostRouting<Repo>([], worktree, repoLookup)
    const repo = routing.kind === 'resolved' ? routing.repo : undefined
    if (!repo) {
      return { visible: true, ownership: 'unknown-legacy', forgotten: false }
    }
    const detected = this.toDetected(repo, worktree, {
      matcher,
      defaultsSupported,
      settingsOverride,
      repoOwnerCount: repoLookup.rowsFor(repo.id).length,
      selectedCheckoutCanonicalPath: peekSelectedCheckoutCanonicalPath(repo)
    })
    return {
      visible: detected.visible,
      ownership: detected.ownership,
      forgotten: isForgottenWorktreePath(worktree.path, repo)
    }
  }

  buildVisibilityMatchers(
    worktrees: readonly Worktree[],
    defaultsSupported = true,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>
  ): Map<string, WorktreeVisibilitySourceMatcher> {
    return buildRuntimeWorktreeVisibilityMatchers(
      this.deps.getStore()?.getRepos() ?? [],
      worktrees,
      this.visibilityDefaults(defaultsSupported, settingsOverride)
    )
  }

  private toDetected(
    repo: Repo,
    worktree: Worktree,
    options: {
      matcher?: WorktreeVisibilitySourceMatcher
      defaultsSupported?: boolean
      settingsOverride?: ReturnType<RuntimeStore['getSettings']>
      providedMeta?: WorktreeMeta | null
      repoOwnerCount?: number
      selectedCheckoutCanonicalPath?: string
    } = {}
  ) {
    const {
      matcher,
      defaultsSupported = true,
      settingsOverride,
      providedMeta,
      repoOwnerCount,
      selectedCheckoutCanonicalPath
    } = options
    const store = this.deps.getStore()
    const settings = settingsOverride ?? store?.getSettings()
    if (!settings) {
      return {
        ...worktree,
        ownership: 'unknown-legacy' as const,
        selectedCheckout: false,
        visible: true
      }
    }
    const visibilityDefaults = this.visibilityDefaults(defaultsSupported, settings)
    return toDetectedWorktree({
      repo,
      worktree,
      meta:
        providedMeta === undefined
          ? store
            ? readRuntimeWorktreeMetadata(store, repo, worktree.id, repoOwnerCount)
            : undefined
          : (providedMeta ?? undefined),
      settings: { ...settings, worktreeVisibilityDefaults: visibilityDefaults },
      knownOrcaLayouts: buildKnownOrcaWorkspaceLayouts(settings, repo),
      isLegacyRepoForVisibility: isLegacyRepoForExternalWorktreeVisibility(repo),
      worktreeVisibilitySourceMatcher: matcher,
      selectedCheckoutCanonicalPath
    })
  }

  async listRetiredNames(repoSelector: string): Promise<{
    retiredNamesByRepo: Record<string, readonly string[]>
    retiredNameTiersByRepo: Record<string, number>
  }> {
    const store = this.deps.getStore()
    if (!store || !hasRetiredNameRegistryStore(store)) {
      return { retiredNamesByRepo: {}, retiredNameTiersByRepo: {} }
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    const settings = store.getSettings()
    const registry = await getRetiredNameRegistryForRepo(store, repo, store.getRepos(), settings, {
      passive: true
    })
    return {
      retiredNamesByRepo: { [repo.id]: registry.names },
      retiredNameTiersByRepo: { [repo.id]: registry.exhaustedTiers }
    }
  }

  private visibilityDefaults(
    defaultsSupported: boolean,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>
  ) {
    const defaults =
      settingsOverride !== undefined
        ? settingsOverride.worktreeVisibilityDefaults
        : this.deps.getStore()?.getSettings().worktreeVisibilityDefaults
    return defaultsSupported || !defaults ? defaults : { external: defaults.external }
  }
}
