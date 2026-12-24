import { readRuntimeListingMetadata, readRuntimeWorktreeMetadata } from './runtime-listing-metadata'
import type {
  DetectedWorktreeQueryOptions,
  RuntimeManagedWorktreeQueryDependencies
} from './runtime-managed-worktree-query-dependencies'
import { resolveWorktreeHostRouting } from './worktree-launch-host-repo'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { buildRuntimeWorktreeVisibilityMatchers } from './runtime-worktree-visibility'
import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import type { DetectedWorktreeListResult, Worktree } from '../../../../shared/worktree/types'
import {
  runtimeHiddenHostIds,
  runtimeHiddenRepos,
  withoutHiddenHosts
} from './runtime-visible-catalog'
import { localWorktreeCatalogVersionAt } from '../../../workspaces/catalog/local-worktree-scan-generation'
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
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources,
  type WorktreeVisibilitySourceMatcher
} from '../../../../shared/worktree/visibility/visibility-sources'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { pruneLineageForMissingRepoWorktrees } from '../../../workspaces/catalog/worktree-lineage-pruning'
import {
  canPruneAuthoritativeLocalMetadata,
  pruneMetadataMissingFromAuthoritativeLocalScan
} from '../../../ipc/worktrees/listing/authoritative-local-worktree-metadata-pruning'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import { scanRuntimeWorktreesUntilNotOvertaken } from './runtime-witnessed-worktree-scan'
import { listDetectedRuntimeFolderWorkspaces } from './runtime-worktree-filesystem'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import {
  projectPendingWorktreeRemovals,
  snapshotPendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-listing'
import {
  getRetiredNameRegistryForRepo,
  hasRetiredNameRegistryStore
} from '../../../workspaces/removal/retirement/worktree-name-retirement'

export class RuntimeManagedWorktreeQueries {
  constructor(private readonly deps: RuntimeManagedWorktreeQueryDependencies) {}

  async list(
    repoSelector: string | undefined,
    limit: number,
    defaultsSupported = true
  ): Promise<RuntimeWorktreeListResult> {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const resolved = await this.deps.listResolved()
    const scopedRepo = repoSelector ? await this.deps.resolveRepo(repoSelector) : null
    const repos = this.deps.getStore()?.getRepos() ?? []
    const repoLookup = createRepoRowExecutionHostLookup(repos)
    const matchers = buildRuntimeWorktreeVisibilityMatchers(
      repos,
      resolved,
      this.visibilityDefaults(defaultsSupported)
    )
    const hiddenRepos = runtimeHiddenRepos(this.deps.getStore())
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
      return this.toDetected(
        routing.repo,
        worktree,
        matchers.get(getRepoHostIdentityForParts(worktree.repoId, routing.hostId)),
        defaultsSupported,
        undefined,
        undefined,
        repoLookup.rowsFor(routing.repo.id).length
      ).visible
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
    options: DetectedWorktreeQueryOptions = {}
  ): Promise<DetectedWorktreeListResult> {
    const { defaultsSupported = true, acceptRepoCatalogKind = true, verifyNow = false } = options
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
          this.toDetected(repo, worktree, matcher, defaultsSupported, visibilitySettings, meta)
      )
    }
    const pending = verifyNow ? snapshotPendingWorktreeRemovals() : undefined
    // A detected listing may prune metadata, so capture the hygiene claim before scanning.
    const scan = await scanRuntimeWorktreesUntilNotOvertaken(store, repo, (owner) =>
      this.deps.scanRepo(owner, { claimsHygiene: true, verifyNow })
    )
    // Publish overtaken scans as non-authoritative: throwing would drop client rows. Prune nothing; the overtaking mutation's event requests a fresh listing.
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
      if (scan.lineagePrune && scan.authorityCurrent()) {
        pruneLineageForMissingRepoWorktrees(store, repo, scan.worktrees, scan.lineagePrune)
      }
    }
    const matcher = createWorktreeVisibilitySourceMatcher(
      [repo.path, ...scan.worktrees.map((worktree) => worktree.path)],
      resolveCustomWorktreeVisibilitySources(repo, visibilityDefaults),
      resolveConfiguredWorktreeBasePaths(repo)
    )
    const expectedHostId = getRepoExecutionHostId(repo)
    const listed = readRuntimeListingMetadata(store, repo, scan)
    const repoOwnerCount = listed.repoOwnerCount
    const detected = scan.worktrees.map((gitWorktree) => {
      const id = `${repo.id}::${gitWorktree.path}`
      const meta = readWorktreeMetaForHost(store, id, expectedHostId) ?? listed.ownedMeta(id)
      const worktree = {
        ...mergeWorktree(repo.id, gitWorktree, meta, repo.displayName),
        hostId: repoOwnerCount === 1 ? (meta?.hostId ?? expectedHostId) : expectedHostId
      }
      const result = this.toDetected(
        repo,
        worktree,
        matcher,
        defaultsSupported,
        visibilitySettings,
        meta ?? null
      )
      return scan.ok ? result : applyMetadataFallbackVisibility(result)
    })
    // A listing can include unregistered leftovers for retrying a removal. They cannot authorize a write.
    const rows = pending
      ? projectPendingWorktreeRemovals(detected, (row) => row.id, false, pending)
      : detected
    return {
      repoId: repo.id,
      repoKind: 'git',
      authoritative: scan.ok && !scan.superseded && scan.authorityCurrent(),
      source: scan.ok ? 'git' : 'metadata-fallback',
      workspaceMetadata: listed.workspaceMetadata,
      // Stamp the scan's starting generation: that is the catalog its rows describe.
      catalogVersion: localWorktreeCatalogVersionAt(scan.scanGeneration),
      worktrees: projectWorktreeLineageWithHostPeers(store, repo, rows)
    }
  }

  isVisible(
    worktree: Worktree,
    matcher?: WorktreeVisibilitySourceMatcher,
    defaultsSupported = true,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>,
    repoLookup = createRepoRowExecutionHostLookup(this.deps.getStore()?.getRepos() ?? [])
  ): boolean {
    const routing = resolveWorktreeHostRouting<Repo>([], worktree, repoLookup)
    const repo = routing.kind === 'resolved' ? routing.repo : undefined
    return repo
      ? this.toDetected(
          repo,
          worktree,
          matcher,
          defaultsSupported,
          settingsOverride,
          undefined,
          repoLookup.rowsFor(repo.id).length
        ).visible
      : true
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
    matcher?: WorktreeVisibilitySourceMatcher,
    defaultsSupported = true,
    settingsOverride?: ReturnType<RuntimeStore['getSettings']>,
    providedMeta?: WorktreeMeta | null,
    repoOwnerCount?: number
  ) {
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
      worktreeVisibilitySourceMatcher: matcher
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
