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
  Partial<Pick<Store, 'onStateWritten' | 'onWorktreeMetaWritten'>>

type ProbeBuilder = (store: PortProbeStore, repoId?: string) => WorkspacePortProbe[]
type ProbeNormalizer = (probes: readonly WorkspacePortProbe[]) => NormalizedWorkspacePortProbe[]

export class WorkspacePortProbeSnapshot {
  private readonly normalizedByRawPath = new Map<string, string>()
  private index: WorkspacePortPathIndex | null = null
  private hasEffectiveAliases = false
  private aliasesComplete: boolean
  readonly revision: number
  readonly cacheKey: string
  readonly probes: readonly WorkspacePortProbe[]
  readonly normalized: readonly NormalizedWorkspacePortProbe[]
  readonly worktreeIds: ReadonlySet<string>
  readonly uniquePaths: readonly string[]
  readonly aliases: ReadonlyMap<string, string | null>

  constructor(
    private readonly owner: StorePortProbeCache,
    revision: number,
    cacheKey: string,
    probes: readonly WorkspacePortProbe[],
    normalized: readonly NormalizedWorkspacePortProbe[]
  ) {
    this.revision = revision
    this.cacheKey = cacheKey
    this.probes = probes
    this.normalized = normalized
    this.aliases = owner.aliases
    const worktreeIds = new Set<string>()
    const uniquePaths: string[] = []
    for (const entry of normalized) {
      worktreeIds.add(entry.worktree.id)
      if (!this.normalizedByRawPath.has(entry.worktree.path)) {
        this.normalizedByRawPath.set(entry.worktree.path, entry.normalizedPath)
        uniquePaths.push(entry.worktree.path)
      }
    }
    this.worktreeIds = worktreeIds
    this.uniquePaths = uniquePaths
    this.aliasesComplete = uniquePaths.length === 0
  }

  hasPath(workspacePath: string): boolean {
    return this.normalizedByRawPath.has(workspacePath)
  }

  isAliasesFresh(now: number): boolean {
    return !this.owner.isAliasRefreshDue(now) && this.aliasesComplete
  }

  expireAliasesIfDue(now: number): boolean {
    return this.owner.expireAliasesIfDue(now)
  }

  recordAlias(workspacePath: string, normalizedRealpath: string | null, now: number): void {
    if (this.revision === this.owner.revision) {
      this.owner.recordAlias(workspacePath, normalizedRealpath, now)
    }
  }

  invalidateAlias(workspacePath: string): void {
    if (this.revision === this.owner.revision) {
      this.owner.invalidateAlias(workspacePath)
    }
  }

  refreshAliasesComplete(): boolean {
    this.aliasesComplete = this.uniquePaths.every((p) => this.owner.aliases.has(p))
    return this.aliasesComplete
  }

  getOrBuildIndex(): WorkspacePortPathIndex {
    if (this.index !== null) {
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
    this.hasEffectiveAliases = extraAliases !== null
    this.index = new WorkspacePortPathIndex(
      extraAliases ? [...this.normalized, ...extraAliases] : this.normalized
    )
    return this.index
  }

  onAliasChange(
    workspacePath: string,
    previous: string | null | undefined,
    next: string | null | undefined
  ): void {
    const base = this.normalizedByRawPath.get(workspacePath)
    if (base === undefined) {
      return
    }
    if (next === undefined) {
      this.aliasesComplete = false
    }
    const prevEffective = typeof previous === 'string' && previous !== base ? previous : null
    const nextEffective = typeof next === 'string' && next !== base ? next : null
    if (prevEffective !== nextEffective) {
      this.index = null
    }
  }

  onAliasesCleared(): void {
    this.aliasesComplete = this.uniquePaths.length === 0
    if (this.hasEffectiveAliases) {
      this.index = null
      this.hasEffectiveAliases = false
    }
  }
}

class StorePortProbeCache {
  revision = 1
  private builtRevision = 0
  private fullSnapshot: WorkspacePortProbeSnapshot | null = null
  private readonly byRepoId = new Map<string, WorkspacePortProbeSnapshot>()
  readonly aliases = new Map<string, string | null>()
  private aliasesRefreshedAt = 0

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
    this.forEachSnapshot((snapshot) => snapshot.onAliasesCleared())
    return true
  }

  recordAlias(workspacePath: string, normalizedRealpath: string | null, now: number): void {
    const previous = this.aliases.get(workspacePath)
    this.aliases.set(workspacePath, normalizedRealpath)
    if (this.aliasesRefreshedAt === 0) {
      this.aliasesRefreshedAt = now
    }
    if (previous !== normalizedRealpath) {
      this.forEachSnapshot((s) => s.onAliasChange(workspacePath, previous, normalizedRealpath))
    }
  }

  invalidateAlias(workspacePath: string): void {
    const previous = this.aliases.get(workspacePath)
    if (previous === undefined) {
      return
    }
    this.aliases.delete(workspacePath)
    if (this.aliases.size === 0) {
      this.aliasesRefreshedAt = 0
    }
    this.forEachSnapshot((s) => s.onAliasChange(workspacePath, previous, undefined))
  }

  private forEachSnapshot(visit: (snapshot: WorkspacePortProbeSnapshot) => void): void {
    if (this.fullSnapshot) {
      visit(this.fullSnapshot)
    }
    for (const snapshot of this.byRepoId.values()) {
      visit(snapshot)
    }
  }

  getSnapshot(
    store: PortProbeStore,
    repoId: string | undefined,
    buildProbes: ProbeBuilder,
    normalizeProbes: ProbeNormalizer
  ): WorkspacePortProbeSnapshot {
    if (this.builtRevision !== this.revision || !this.fullSnapshot) {
      const probes = buildProbes(store)
      const full = new WorkspacePortProbeSnapshot(
        this,
        this.revision,
        `${this.revision}:*`,
        probes,
        normalizeProbes(probes)
      )
      for (const cachedPath of this.aliases.keys()) {
        if (!full.hasPath(cachedPath)) {
          this.aliases.delete(cachedPath)
        }
      }
      if (this.aliases.size === 0) {
        this.aliasesRefreshedAt = 0
      }
      this.fullSnapshot = full
      this.byRepoId.clear()
      this.builtRevision = this.revision
    }
    if (!repoId) {
      return this.fullSnapshot
    }
    let repoSnapshot = this.byRepoId.get(repoId)
    if (!repoSnapshot) {
      const probes: WorkspacePortProbe[] = []
      const normalized: NormalizedWorkspacePortProbe[] = []
      for (let i = 0; i < this.fullSnapshot.probes.length; i += 1) {
        if (this.fullSnapshot.probes[i].repoId === repoId) {
          probes.push(this.fullSnapshot.probes[i])
          normalized.push(this.fullSnapshot.normalized[i])
        }
      }
      repoSnapshot = new WorkspacePortProbeSnapshot(
        this,
        this.revision,
        `${this.revision}:${repoId}`,
        probes,
        normalized
      )
      this.byRepoId.set(repoId, repoSnapshot)
    }
    return repoSnapshot
  }

  createOneShotSnapshot(
    cacheKey: string,
    probes: readonly WorkspacePortProbe[],
    normalized: readonly NormalizedWorkspacePortProbe[]
  ): WorkspacePortProbeSnapshot {
    const snapshot = new WorkspacePortProbeSnapshot(
      this,
      this.revision,
      cacheKey,
      probes,
      normalized
    )
    this.fullSnapshot = snapshot
    return snapshot
  }
}

const storeCaches = new WeakMap<PortProbeStore, StorePortProbeCache>()

function getOrCreateStoreCache(store: PortProbeStore): StorePortProbeCache | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  let cache = storeCaches.get(store)
  if (!cache) {
    const created = new StorePortProbeCache()
    cache = created
    storeCaches.set(store, created)
    const hasMetaWriteListener = typeof store.onWorktreeMetaWritten === 'function'
    store.onStateWritten((domains, options) => {
      if (domains === undefined || domains.some((domain) => CATALOG_DOMAINS.has(domain))) {
        created.bumpRevision()
        return
      }
      if (
        domains.some((domain) => WORKTREE_META_DOMAINS.has(domain)) &&
        (!hasMetaWriteListener || !options?.preservesWorktreeMetaKeys)
      ) {
        created.bumpRevision()
      }
    })
    if (hasMetaWriteListener) {
      store.onWorktreeMetaWritten?.(({ previous, next }) => {
        if (previous?.displayName !== next.displayName) {
          created.bumpRevision()
        }
      })
    }
  }
  return cache
}

export function getCachedStoreWorkspacePortProbeSnapshot(
  store: PortProbeStore,
  repoId: string | undefined,
  buildProbes: ProbeBuilder,
  normalizeProbes: ProbeNormalizer
): WorkspacePortProbeSnapshot {
  const cache = getOrCreateStoreCache(store)
  if (cache) {
    return cache.getSnapshot(store, repoId, buildProbes, normalizeProbes)
  }
  const probes = buildProbes(store, repoId)
  const rows = probes.map((w) => `${w.id}\0${w.repoId}\0${w.displayName}\0${w.path}`).sort()
  return new StorePortProbeCache().createOneShotSnapshot(
    `uncached:${repoId ?? '*'}:${rows.join('\n')}`,
    probes,
    normalizeProbes(probes)
  )
}
