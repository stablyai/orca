import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../shared/worktree/host-qualified-identity'

export type ResolvedWorktreeSnapshot = {
  worktrees: ResolvedWorktree[]
  platformByRepoId: ReadonlyMap<string, NodeJS.Platform>
}

type IndexedWorktrees = ResolvedWorktree | ResolvedWorktree[]

type ResolvedCache = ResolvedWorktreeSnapshot & {
  expiresAt: number
  inventoryRevision: number
  /** The published rows by host-qualified id, built with the snapshot it belongs to. */
  byHostKey: ReadonlyMap<HostScopedWorktreeKey, ResolvedWorktree>
  /** The published rows by exact worktree id, built with the snapshot it belongs to. */
  byId: ReadonlyMap<string, IndexedWorktrees>
  /** Lazily built normalized-id index for exact-id misses (e.g. case/slash aliases). */
  byIdentityKey: ReadonlyMap<string, IndexedWorktrees> | null
}
type ResolvedInFlight = {
  generation: number
  inventoryRevision: number
  promise: Promise<ResolvedWorktreeSnapshot>
}
export class RuntimeResolvedWorktreeCache {
  private resolved: ResolvedCache | null = null
  private resolvedInFlight: ResolvedInFlight | null = null
  private resolvedGeneration = 0

  onInvalidate?: (rows: readonly ResolvedWorktree[]) => void

  get generation(): number {
    return this.resolvedGeneration
  }

  peek(): ResolvedCache | null {
    return this.resolved
  }

  /** One published row by its host and id, or undefined when none is published. */
  lookup(hostId: ExecutionHostId, worktreeId: string): ResolvedWorktree | undefined {
    return this.resolved?.byHostKey.get(composeWorktreeHostIdentity(hostId, worktreeId))
  }

  /** Indexed `id:` candidates for the published snapshot (exact id, then normalized identity key); null if `worktrees` is not the published array. */
  matchById(
    worktrees: readonly ResolvedWorktree[],
    worktreeId: string,
    requiredHostId?: ExecutionHostId
  ): ResolvedWorktree[] | null {
    const cached = this.resolved
    if (!cached || cached.worktrees !== worktrees) {
      return null
    }
    const exact = filterIndexedByHost(cached.byId.get(worktreeId), requiredHostId)
    if (exact.length > 0) {
      return exact
    }
    cached.byIdentityKey ??= indexByIdentityKey(cached.worktrees)
    return filterIndexedByHost(
      cached.byIdentityKey.get(worktreeIdentityKey(worktreeId)),
      requiredHostId
    )
  }

  /** True when a published snapshot already covers `inventoryRevision`, ignoring TTL age. */
  isCurrent(inventoryRevision: number): boolean {
    return this.resolved !== null && this.resolved.inventoryRevision === inventoryRevision
  }

  /** Revision invalidates catalogs missing newly registered repos; TTL alone could wrongly report remote worktrees absent. */
  isFresh(inventoryRevision: number, now = Date.now()): boolean {
    return (
      this.isCurrent(inventoryRevision) && this.resolved !== null && this.resolved.expiresAt > now
    )
  }

  async getSnapshot(
    compute: () => Promise<ResolvedWorktreeSnapshot>,
    ttlMs: number,
    inventoryRevision: number
  ): Promise<ResolvedWorktreeSnapshot> {
    if (this.resolved && this.isFresh(inventoryRevision)) {
      return this.resolved
    }
    const generation = this.resolvedGeneration
    if (
      this.resolvedInFlight?.generation === generation &&
      this.resolvedInFlight.inventoryRevision === inventoryRevision
    ) {
      return this.resolvedInFlight.promise
    }
    const promise = compute()
    this.resolvedInFlight = { generation, inventoryRevision, promise }
    try {
      const result = await promise
      // Revisions overlap within a generation; a scan finishing late must not replace a newer one.
      if (
        generation === this.resolvedGeneration &&
        (this.resolved?.inventoryRevision ?? inventoryRevision) <= inventoryRevision
      ) {
        const { byHostKey, byId } = indexSnapshot(result.worktrees)
        // Start TTL on completion or slow computation publishes already-expired entries.
        this.resolved = {
          ...result,
          inventoryRevision,
          expiresAt: Date.now() + ttlMs,
          byHostKey,
          byId,
          byIdentityKey: null
        }
      }
      return result
    } finally {
      if (this.resolvedInFlight?.promise === promise) {
        this.resolvedInFlight = null
      }
    }
  }

  invalidateResolved(): void {
    if (this.resolved) {
      this.onInvalidate?.(this.resolved.worktrees)
    }
    this.resolvedGeneration += 1
    this.resolved = null
  }
}

function appendIndexedRow(
  map: Map<string, IndexedWorktrees>,
  key: string,
  worktree: ResolvedWorktree
): void {
  const existing = map.get(key)
  if (existing === undefined) {
    map.set(key, worktree)
  } else if (Array.isArray(existing)) {
    existing.push(worktree)
  } else {
    map.set(key, [existing, worktree])
  }
}

function filterIndexedByHost(
  entry: IndexedWorktrees | undefined,
  requiredHostId?: ExecutionHostId
): ResolvedWorktree[] {
  if (entry === undefined) {
    return []
  }
  if (!Array.isArray(entry)) {
    return requiredHostId === undefined || entry.hostId === requiredHostId ? [entry] : []
  }
  return requiredHostId === undefined
    ? entry.slice()
    : entry.filter((row) => row.hostId === requiredHostId)
}

/** Part of publishing a snapshot: one pass over rows the publication already holds. */
function indexSnapshot(worktrees: readonly ResolvedWorktree[]): {
  byHostKey: Map<HostScopedWorktreeKey, ResolvedWorktree>
  byId: Map<string, IndexedWorktrees>
} {
  const byHostKey = new Map<HostScopedWorktreeKey, ResolvedWorktree>()
  const byId = new Map<string, IndexedWorktrees>()
  for (const worktree of worktrees) {
    const hostId = worktree.identity?.executionHostId ?? worktree.hostId
    if (hostId) {
      byHostKey.set(composeWorktreeHostIdentity(hostId, worktree.id), worktree)
    }
    appendIndexedRow(byId, worktree.id, worktree)
  }
  return { byHostKey, byId }
}

function indexByIdentityKey(worktrees: readonly ResolvedWorktree[]): Map<string, IndexedWorktrees> {
  const byIdentityKey = new Map<string, IndexedWorktrees>()
  for (const worktree of worktrees) {
    appendIndexedRow(byIdentityKey, worktreeIdentityKey(worktree.id), worktree)
  }
  return byIdentityKey
}
