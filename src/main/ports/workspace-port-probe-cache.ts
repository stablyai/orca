import type { Store } from '../persistence/loading-store/store'
import {
  REPO_CATALOG_DOMAINS,
  WORKTREE_METADATA_DOMAINS
} from '../persistence/profile-save-domains'
import type { WorkspacePortProbe } from '../../shared/workspace/ports/workspace-ports'
import type { NormalizedWorkspacePortProbe } from './local-workspace-port-scan-state'
import { WorkspacePortPathIndex } from './workspace-port-path-index'

export const ALIAS_REFRESH_INTERVAL_MS = 10 * 60 * 1_000

const CATALOG_DOMAINS = new Set<string>(REPO_CATALOG_DOMAINS)
const WORKTREE_META_DOMAINS = new Set<string>(WORKTREE_METADATA_DOMAINS)

export type PortProbeStore = Pick<Store, 'getRepos' | 'getAllWorktreeMeta'> &
  Partial<Pick<Store, 'getAllWorktreeMetaForHost' | 'onStateWritten' | 'onWorktreeMetaWritten'>>

type ProbeBuilder = (store: PortProbeStore, repoId?: string) => WorkspacePortProbe[]
type ProbeNormalizer = (probes: readonly WorkspacePortProbe[]) => NormalizedWorkspacePortProbe[]

export class WorkspacePortProbeSnapshot {
  private readonly normalizedByRawPath = new Map<string, string>()
  private readonly byWorktreeId = new Map<string, WorkspacePortProbe>()
  private index: WorkspacePortPathIndex | null = null
  private indexGeneration = -1
  private aliasesComplete: boolean
  private aliasesCompleteGeneration: number
  readonly worktreeIds: ReadonlySet<string>
  readonly uniquePaths: readonly string[]
  readonly aliases: ReadonlyMap<string, string | null>

  constructor(
    private readonly owner: StorePortProbeCache,
    readonly revision: number,
    readonly cacheKey: string,
    readonly probes: readonly WorkspacePortProbe[],
    readonly normalized: readonly NormalizedWorkspacePortProbe[],
    readonly repoId?: string
  ) {
    this.aliases = owner.aliases
    const worktreeIds = new Set<string>()
    const uniquePaths: string[] = []
    for (const entry of normalized) {
      worktreeIds.add(entry.worktree.id)
      this.byWorktreeId.set(entry.worktree.id, entry.worktree)
      if (!this.normalizedByRawPath.has(entry.worktree.path)) {
        this.normalizedByRawPath.set(entry.worktree.path, entry.normalizedPath)
        uniquePaths.push(entry.worktree.path)
      }
    }
    this.worktreeIds = worktreeIds
    this.uniquePaths = uniquePaths
    this.aliasesComplete = uniquePaths.length === 0
    this.aliasesCompleteGeneration = this.aliasesComplete ? owner.aliasRemovalGeneration : -1
  }

  isCurrent(): boolean {
    return this.revision === this.owner.revision
  }

  latest(): WorkspacePortProbeSnapshot {
    return this.isCurrent() ? this : this.owner.getSnapshot(this.repoId)
  }

  hasPath(workspacePath: string): boolean {
    return this.normalizedByRawPath.has(workspacePath)
  }

  getWorktree(worktreeId: string): WorkspacePortProbe | undefined {
    return this.byWorktreeId.get(worktreeId)
  }

  isAliasesFresh(now: number): boolean {
    return (
      !this.owner.isAliasRefreshDue(now) &&
      this.aliasesComplete &&
      this.aliasesCompleteGeneration === this.owner.aliasRemovalGeneration
    )
  }

  expireAliasesIfDue(now: number): boolean {
    return this.owner.expireAliasesIfDue(now)
  }

  recordAlias(workspacePath: string, normalizedRealpath: string | null, now: number): boolean {
    if (!this.isCurrent()) {
      return false
    }
    const base = this.normalizedByRawPath.get(workspacePath)
    return base !== undefined
      ? this.owner.recordAlias(workspacePath, normalizedRealpath, base, now)
      : false
  }

  invalidateAlias(workspacePath: string): void {
    if (this.isCurrent()) {
      this.owner.invalidateAlias(workspacePath)
    }
  }

  refreshAliasesComplete(): boolean {
    const complete = this.uniquePaths.every((p) => this.owner.aliases.has(p))
    this.aliasesComplete = complete
    this.aliasesCompleteGeneration = complete ? this.owner.aliasRemovalGeneration : -1
    return complete
  }

  getOrBuildIndex(): WorkspacePortPathIndex {
    if (this.index !== null && this.indexGeneration === this.owner.effectiveAliasGeneration) {
      return this.index
    }
    let extraAliases: NormalizedWorkspacePortProbe[] | null = null
    for (const probe of this.normalized) {
      const resolved = this.owner.aliases.get(probe.worktree.path)
      if (resolved && resolved !== probe.normalizedPath) {
        extraAliases ??= []
        extraAliases.push({ ...probe, normalizedPath: resolved })
      }
    }
    this.index = new WorkspacePortPathIndex(
      extraAliases ? [...this.normalized, ...extraAliases] : this.normalized
    )
    this.indexGeneration = this.owner.effectiveAliasGeneration
    return this.index
  }
}

class StorePortProbeCache {
  revision = 1
  aliasRemovalGeneration = 0
  effectiveAliasGeneration = 0
  private builtRevision = 0
  private fullSnapshot: WorkspacePortProbeSnapshot | null = null
  private readonly byRepoId = new Map<string, WorkspacePortProbeSnapshot>()
  readonly aliases = new Map<string, string | null>()
  private readonly effectiveAliasPaths = new Set<string>()
  private aliasesRefreshedAt = 0

  constructor(
    private readonly store: PortProbeStore,
    private readonly buildProbes: ProbeBuilder,
    private readonly normalizeProbes: ProbeNormalizer
  ) {}

  bumpRevision(): void {
    this.revision += 1
    this.builtRevision = 0
    this.fullSnapshot = null
    this.byRepoId.clear()
  }

  isAliasRefreshDue(now: number): boolean {
    return (
      this.aliases.size > 0 &&
      this.aliasesRefreshedAt > 0 &&
      now - this.aliasesRefreshedAt >= ALIAS_REFRESH_INTERVAL_MS
    )
  }

  expireAliasesIfDue(now: number): boolean {
    if (!this.isAliasRefreshDue(now)) {
      return false
    }
    this.aliases.clear()
    this.aliasesRefreshedAt = 0
    this.aliasRemovalGeneration += 1
    if (this.effectiveAliasPaths.size > 0) {
      this.effectiveAliasPaths.clear()
      this.effectiveAliasGeneration += 1
    }
    return true
  }

  recordAlias(
    workspacePath: string,
    normalizedRealpath: string | null,
    baseNormalized: string,
    now: number
  ): boolean {
    const prev = this.aliases.get(workspacePath)
    this.aliases.set(workspacePath, normalizedRealpath)
    this.aliasesRefreshedAt ||= now
    const prevEff = typeof prev === 'string' && prev !== baseNormalized ? prev : null
    const nextEff =
      typeof normalizedRealpath === 'string' && normalizedRealpath !== baseNormalized
        ? normalizedRealpath
        : null
    if (nextEff !== null) {
      this.effectiveAliasPaths.add(workspacePath)
    } else {
      this.effectiveAliasPaths.delete(workspacePath)
    }
    if (prevEff === nextEff) {
      return false
    }
    this.effectiveAliasGeneration += 1
    return true
  }

  invalidateAlias(workspacePath: string): void {
    if (!this.aliases.delete(workspacePath)) {
      return
    }
    this.aliasRemovalGeneration += 1
    this.aliasesRefreshedAt = this.aliases.size === 0 ? 0 : this.aliasesRefreshedAt
    this.effectiveAliasGeneration += this.effectiveAliasPaths.delete(workspacePath) ? 1 : 0
  }

  getSnapshot(repoId?: string): WorkspacePortProbeSnapshot {
    if (this.builtRevision !== this.revision || !this.fullSnapshot) {
      const probes = this.buildProbes(this.store)
      const full = new WorkspacePortProbeSnapshot(
        this,
        this.revision,
        `${this.revision}:all`,
        probes,
        this.normalizeProbes(probes)
      )
      let removedAny = 0
      let removedEff = 0
      for (const cachedPath of this.aliases.keys()) {
        if (!full.hasPath(cachedPath)) {
          this.aliases.delete(cachedPath)
          removedAny = 1
          removedEff |= this.effectiveAliasPaths.delete(cachedPath) ? 1 : 0
        }
      }
      this.aliasRemovalGeneration += removedAny
      this.effectiveAliasGeneration += removedEff
      this.aliasesRefreshedAt = this.aliases.size === 0 ? 0 : this.aliasesRefreshedAt
      this.fullSnapshot = full
      this.byRepoId.clear()
      this.builtRevision = this.revision
    }
    if (!repoId) {
      return this.fullSnapshot
    }
    const existing = this.byRepoId.get(repoId)
    if (existing) {
      return existing
    }
    const probes = this.fullSnapshot.probes.filter((p) => p.repoId === repoId)
    const normalized = this.fullSnapshot.normalized.filter((n) => n.worktree.repoId === repoId)
    const repoSnapshot = new WorkspacePortProbeSnapshot(
      this,
      this.revision,
      `${this.revision}:repo:${repoId}`,
      probes,
      normalized,
      repoId
    )
    if (probes.length > 0) {
      this.byRepoId.set(repoId, repoSnapshot)
    }
    return repoSnapshot
  }
}

const storeCaches = new WeakMap<PortProbeStore, StorePortProbeCache>()

function getOrCreateStoreCache(
  store: PortProbeStore,
  buildProbes: ProbeBuilder,
  normalizeProbes: ProbeNormalizer
): StorePortProbeCache | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  let cache = storeCaches.get(store)
  if (!cache) {
    const created = new StorePortProbeCache(store, buildProbes, normalizeProbes)
    cache = created
    storeCaches.set(store, created)
    const hasMetaWrite = typeof store.onWorktreeMetaWritten === 'function'
    store.onStateWritten((domains, options) => {
      const isCatalog =
        domains === undefined || domains.some((domain) => CATALOG_DOMAINS.has(domain))
      const isStructuralMeta =
        !isCatalog &&
        domains.some((domain) => WORKTREE_META_DOMAINS.has(domain)) &&
        (!hasMetaWrite ||
          !options?.preservesWorktreeMetaKeys ||
          !options.notifiesWorktreeMetaListeners)
      if (isCatalog || isStructuralMeta) {
        created.bumpRevision()
      }
    })
    store.onWorktreeMetaWritten?.(({ previous, next }) => {
      if (
        previous?.displayName !== next.displayName ||
        previous?.taskFolderRoot !== next.taskFolderRoot ||
        previous?.hostId !== next.hostId ||
        previous?.instanceId !== next.instanceId
      ) {
        created.bumpRevision()
      }
    })
  }
  return cache
}

export function getCachedStoreWorkspacePortProbeSnapshot(
  store: PortProbeStore,
  repoId: string | undefined,
  buildProbes: ProbeBuilder,
  normalizeProbes: ProbeNormalizer
): WorkspacePortProbeSnapshot {
  const cache = getOrCreateStoreCache(store, buildProbes, normalizeProbes)
  if (cache) {
    return cache.getSnapshot(repoId)
  }
  const oneShot = new StorePortProbeCache(store, buildProbes, normalizeProbes)
  const probes = buildProbes(store, repoId)
  const rows = probes
    .map((w) => `${w.id}\0${w.repoId}\0${w.hostId}\0${w.instanceId}\0${w.displayName}\0${w.path}`)
    .sort()
  return new WorkspacePortProbeSnapshot(
    oneShot,
    oneShot.revision,
    `uncached:${repoId ? `repo:${repoId}` : 'all'}:${rows.join('\n')}`,
    probes,
    normalizeProbes(probes),
    repoId
  )
}
