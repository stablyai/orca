import type { Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  buildLayoutNameIndex,
  LAYOUT_INDEX_MAP_THRESHOLD,
  LAYOUT_STAT_QUIET,
  LAYOUT_STAT_RESTAT,
  LAYOUT_STAT_UNKNOWN,
  readLayoutStat,
  writeLayoutStat,
  type CachedDirectoryLayout,
  type SessionDiscoveredFile
} from './session-discovery-layout-stats'
import type { DirectoryIdentity } from './session-file-observation'

export type { CachedDirectoryLayout, SessionDiscoveredFile }

/** The stat a file was last indexed with; the owner already retains it, so the cache copies nothing. */
export type SessionCommittedStat = {
  mtimeMs: number
  sizeBytes: number | null
  identity: { dev: number; ino: number } | null
}

const DIR_ENTRY_OTHER = 0
export const DIR_ENTRY_FILE = 1
export const DIR_ENTRY_DIR = 2

type PendingLayoutStatUpdate = {
  readonly layout: CachedDirectoryLayout
  readonly updates: { path: string; name: string; observation: SessionDiscoveredFile | null }[]
}

/** `skip` counts the passes left before a directory that keeps changing is probed again. */
type DirectoryObservation = { mtimeMs: number; observedAt: number; changes: number; skip: number }

type QuietStat = SessionCommittedStat & { sizeBytes: number }

// A directory changed this close to its observation may change again within the same mtime tick.
export const DIRECTORY_MTIME_GRANULARITY_MS = 2_000
// A directory that changes between probes saves nothing, so its probes back off to about one per sweep.
const DIRECTORY_PROBE_BACKOFF_MAX_PASSES = 15
// Sized above multi-thousand-worktree profiles so sequential scans never thrash LRU.
const MAX_CACHED_DIRECTORIES = 16_384
const MAX_CACHED_ENTRIES_PER_DIRECTORY = 16_384
const MAX_TOTAL_CACHED_ENTRIES = 200_000

/**
 * Lets a walk reuse the committed stat of a quiet file. Directory mtimes expose creates, deletes
 * and atomic renames; an in-place write to a quiet file waits for the owner's next complete restat.
 */
export class SessionDiscoveryStatCache {
  /** One baseline per probed directory, which only directories with several quiet files get. */
  private readonly directories = new Map<string, DirectoryObservation>()
  /** Directory observations of the running pass; an unfinished pass must not mark them seen. */
  private readonly pending = new Map<string, DirectoryObservation | null>()
  /** Probed directories unchanged since their baseline; only their files reuse stats this pass. */
  private readonly unchanged = new Set<string>()
  private readonly layouts = new Map<string, CachedDirectoryLayout>()
  private readonly pendingLayouts = new Map<string, CachedDirectoryLayout | null>()
  private readonly pendingNameIndices = new Map<string, Map<string, number>>()
  private readonly pendingLayoutStats = new Map<string, PendingLayoutStatUpdate>()
  private readonly verifiedLayouts = new Set<string>()
  private readonly uncacheableLayouts = new Set<string>()
  private totalCachedEntries = 0
  /** Files whose last stat failed or differed from their committed row stay restat until it matches. */
  private unsettled = new Set<string>()
  /** A complete restat rebuilds `unsettled` here so vanished paths are not retained. */
  private readonly restatUnsettled = new Set<string>()
  /** Files last modified before this count as quiet. */
  private quietBeforeMs = Number.NEGATIVE_INFINITY
  /** A complete restat reuses nothing and probes nothing; it keeps the baselines of directories it lists. */
  private reuse = false
  private readonly maxDirectories: number
  private readonly maxTotalEntries: number

  constructor(
    private readonly committed: (path: string) => SessionCommittedStat | undefined,
    limits?: { maxDirectories?: number; maxTotalEntries?: number }
  ) {
    this.maxDirectories = limits?.maxDirectories ?? MAX_CACHED_DIRECTORIES
    this.maxTotalEntries = limits?.maxTotalEntries ?? MAX_TOTAL_CACHED_ENTRIES
  }

  get isReusing(): boolean {
    return this.reuse
  }

  get quietBefore(): number {
    return this.quietBeforeMs
  }

  isQuietTimestamp(mtimeMs: number): boolean {
    return mtimeMs < this.quietBeforeMs
  }

  beginPass(quietBeforeMs: number, reuse: boolean): void {
    this.quietBeforeMs = quietBeforeMs
    this.reuse = reuse
    this.unchanged.clear()
    this.pending.clear()
    this.pendingLayouts.clear()
    this.pendingNameIndices.clear()
    this.pendingLayoutStats.clear()
    this.verifiedLayouts.clear()
    this.restatUnsettled.clear()
  }

  /** Call only after the pass finished walking; an aborted walk leaves its directories unseen. */
  endPass(): void {
    if (!this.reuse) {
      // A complete restat listed every directory and stat every file, so drop what it did not see.
      this.directories.clear()
      this.layouts.clear()
      this.uncacheableLayouts.clear()
      this.totalCachedEntries = 0
      this.unsettled = new Set(this.restatUnsettled)
      this.restatUnsettled.clear()
    }
    for (const [path, observation] of this.pending) {
      if (observation) {
        this.directories.set(path, observation)
      } else {
        this.directories.delete(path)
      }
    }
    for (const [path, layout] of this.pendingLayouts) {
      const existing = this.layouts.get(path)
      if (existing) {
        this.totalCachedEntries -= existing.names.length
        this.layouts.delete(path)
      }
      if (layout) {
        if (existing && !existing.layoutOnly) {
          layout.layoutOnly = false
        }
        this.layouts.set(path, layout)
        this.totalCachedEntries += layout.names.length
      }
    }
    for (const [dirKey, entry] of this.pendingLayoutStats) {
      const current = this.layouts.get(dirKey)
      if (current !== entry.layout) {
        continue
      }
      current.layoutOnly = false
      const nameIndex =
        entry.updates.length > LAYOUT_INDEX_MAP_THRESHOLD
          ? buildLayoutNameIndex(current.names)
          : null
      for (const { path, name, observation } of entry.updates) {
        const index = nameIndex ? (nameIndex.get(name) ?? -1) : current.names.indexOf(name)
        if (index !== -1) {
          writeLayoutStat(current, index, observation, this.quietBeforeMs)
          if (observation && this.unsettled.size > 0) {
            this.unsettled.delete(path)
          }
        }
      }
    }
    this.evictOverBudgetLayouts()
    this.pending.clear()
    this.pendingLayouts.clear()
    this.pendingNameIndices.clear()
    this.pendingLayoutStats.clear()
    this.verifiedLayouts.clear()
    this.unchanged.clear()
  }

  canProbeDirectoryLayout(path: string): boolean {
    if (!this.reuse) {
      return false
    }
    const key = directoryKey(path)
    return this.layouts.has(key) && this.directories.get(key)?.skip === 0
  }

  canSeedDirectoryLayout(path: string): boolean {
    const key = directoryKey(path)
    if (this.uncacheableLayouts.has(key)) {
      return false
    }
    const observation = this.directories.get(key)
    return (
      !this.reuse || ((!this.layouts.has(key) || !observation) && (observation?.skip ?? 0) === 0)
    )
  }

  reuseDirectoryLayout(
    path: string,
    identity: DirectoryIdentity,
    layoutOnly = false
  ): CachedDirectoryLayout | undefined {
    if (!this.reuse || identity.dev === 0 || identity.ino === 0) {
      return undefined
    }
    const key = directoryKey(path)
    const layout = this.layouts.get(key)
    if (
      !layout ||
      !sameDirectoryIdentity(layout, identity) ||
      layout.observedAt - layout.mtimeMs < DIRECTORY_MTIME_GRANULARITY_MS
    ) {
      return undefined
    }
    if (!layoutOnly) {
      layout.layoutOnly = false
    }
    this.layouts.delete(key)
    this.layouts.set(key, layout)
    this.observeDirectory(path, identity.mtimeMs)
    this.verifiedLayouts.add(key)
    return layout
  }

  observeDirectoryLayout(
    path: string,
    identity: DirectoryIdentity,
    entries: readonly Dirent[],
    observedAt: number,
    layoutOnly = false
  ): void {
    const key = directoryKey(path)
    const uncacheable =
      identity.dev === 0 || identity.ino === 0 || entries.length > MAX_CACHED_ENTRIES_PER_DIRECTORY
    if (uncacheable) {
      this.uncacheableLayouts.add(key)
      this.evictDirectoryLayout(path)
      this.observeDirectory(path, identity.mtimeMs, observedAt, false)
      return
    }
    const pending = this.pendingLayouts.get(key)
    if (layoutOnly && pending && !pending.layoutOnly && sameDirectoryIdentity(pending, identity)) {
      this.verifiedLayouts.add(key)
      return
    }
    const names: string[] = []
    const kinds = new Uint8Array(entries.length)
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!
      names.push(entry.name)
      kinds[i] = entry.isDirectory()
        ? DIR_ENTRY_DIR
        : entry.isFile()
          ? DIR_ENTRY_FILE
          : DIR_ENTRY_OTHER
    }
    const existing = this.reuse ? this.layouts.get(key) : undefined
    this.pendingLayouts.set(key, {
      key,
      ...identity,
      observedAt,
      names,
      kinds,
      layoutOnly: layoutOnly && (pending?.layoutOnly ?? existing?.layoutOnly ?? true)
    })
    this.pendingNameIndices.delete(key)
    // Never mark a freshly re-listed directory unchanged: replacement dirs can preserve mtimeMs.
    this.observeDirectory(path, identity.mtimeMs, observedAt, false)
    this.verifiedLayouts.add(key)
  }

  evictDirectoryLayout(path: string): void {
    const key = directoryKey(path)
    this.pendingLayouts.set(key, null)
    this.pendingNameIndices.delete(key)
    this.pendingLayoutStats.delete(key)
    this.verifiedLayouts.delete(key)
  }

  verifiedDirectoryNames(path: string): ReadonlySet<string> | undefined {
    const key = directoryKey(path)
    if (!this.verifiedLayouts.has(key)) {
      return undefined
    }
    const layout = this.pendingLayouts.get(key) ?? this.layouts.get(key)
    return layout ? new Set(layout.names) : undefined
  }

  /** Probe a directory only when it can save more file stats than the probe costs. */
  wantsDirectoryMtime(path: string, entries: readonly Dirent[], allowDev0 = false): boolean {
    if (!this.reuse || (this.directories.get(directoryKey(path))?.skip ?? 0) > 0) {
      return false
    }
    let quiet = 0
    for (const entry of entries) {
      if (entry.isFile() && this.quietRow(join(path, entry.name), allowDev0) && ++quiet >= 2) {
        return true
      }
    }
    return false
  }

  /** Call after listing; a null mtime (unprobed or unreadable) leaves the entries to be restat. */
  observeDirectory(
    path: string,
    mtimeMs: number | null,
    observedAt = Date.now(),
    allowUnchanged = true
  ): void {
    const key = directoryKey(path)
    const previous = this.directories.get(key)
    if (mtimeMs === null) {
      if (!previous) {
        return
      }
      // A complete restat or a backed-off probe keeps the baseline; any other unprobed listing drops it.
      if (!this.reuse) {
        this.pending.set(key, previous)
      } else {
        this.pending.set(key, previous.skip > 0 ? { ...previous, skip: previous.skip - 1 } : null)
      }
      return
    }
    // The granularity guard also covers a change between the listing and this later stat.
    const unchanged =
      allowUnchanged &&
      previous?.mtimeMs === mtimeMs &&
      previous.observedAt - previous.mtimeMs >= DIRECTORY_MTIME_GRANULARITY_MS
    // Any probe that grants no reuse counts, including mtimes too close to or after their observation.
    const changes = this.reuse && previous && !unchanged ? previous.changes + 1 : 0
    this.pending.set(key, {
      mtimeMs,
      observedAt,
      changes,
      skip: Math.min(2 ** changes - 1, DIRECTORY_PROBE_BACKOFF_MAX_PASSES)
    })
    if (unchanged) {
      this.unchanged.add(key)
    } else {
      this.unchanged.delete(key)
    }
  }

  reusableLayoutEntry(
    layout: CachedDirectoryLayout,
    index: number,
    path: string,
    allowDev0 = false
  ): SessionDiscoveredFile | undefined {
    if (!this.reuse || this.unchanged.size === 0 || !this.unchanged.has(layout.key)) {
      return undefined
    }
    const flag = layout.statFlags?.[index] ?? LAYOUT_STAT_UNKNOWN
    if (flag === LAYOUT_STAT_RESTAT) {
      return undefined
    }
    if (flag === LAYOUT_STAT_QUIET) {
      if (this.unsettled.size > 0 && this.unsettled.has(path)) {
        return undefined
      }
      return readLayoutStat(layout, index, path, this.quietBeforeMs, allowDev0)
    }
    return this.reusableCommitted(path, allowDev0)
  }

  reusable(path: string, allowDev0 = false): SessionDiscoveredFile | undefined {
    if (!this.reuse || this.unchanged.size === 0) {
      return undefined
    }
    const dirKey = dirname(path)
    if (!this.unchanged.has(dirKey)) {
      return undefined
    }
    const layout = this.layouts.get(dirKey)
    if (layout) {
      const index = layout.names.indexOf(basename(path))
      if (index !== -1) {
        return this.reusableLayoutEntry(layout, index, path, allowDev0)
      }
    }
    return this.reusableCommitted(path, allowDev0)
  }

  /** Record a fresh stat; null means it failed. */
  observed(path: string, observation: SessionDiscoveredFile | null): void {
    const dirKey = dirname(path)
    const pendingLayout = this.pendingLayouts.get(dirKey)
    if (pendingLayout) {
      const index = this.pendingEntryIndex(dirKey, pendingLayout, basename(path))
      if (index !== -1) {
        pendingLayout.layoutOnly = false
        writeLayoutStat(pendingLayout, index, observation, this.quietBeforeMs)
        if (!observation) {
          this.markUnsettled(path)
        } else if (this.unsettled.size > 0) {
          this.unsettled.delete(path)
        }
        return
      }
    } else if (pendingLayout === undefined) {
      const committedLayout = this.layouts.get(dirKey)
      if (committedLayout && this.unchanged.has(dirKey)) {
        const name = basename(path)
        let entry = this.pendingLayoutStats.get(dirKey)
        if (!entry || entry.layout !== committedLayout) {
          entry = { layout: committedLayout, updates: [] }
          this.pendingLayoutStats.set(dirKey, entry)
        }
        entry.updates.push({ path, name, observation })
        if (!observation) {
          this.markUnsettled(path)
        }
        return
      }
    }
    const row = this.committed(path)
    if (!observation || (row && !matchesRow(row, observation.file))) {
      // A deferred read of a changed file must not be skipped by reusing its stale row next pass.
      this.markUnsettled(path)
    } else if (this.unsettled.size > 0) {
      this.unsettled.delete(path)
    }
  }

  private reusableCommitted(path: string, allowDev0: boolean): SessionDiscoveredFile | undefined {
    const row = this.quietRow(path, allowDev0)
    if (!row) {
      return undefined
    }
    const id = row.identity
    return {
      file: {
        path,
        mtimeMs: row.mtimeMs,
        sizeBytes: row.sizeBytes,
        sidecar: 'none',
        // Rows lack link counts; only a nonzero device proves same-volume hardlinks.
        ...(id ? { dev: id.dev, ino: id.ino, ...(id.dev !== 0 ? { nlink: 2 } : {}) } : {})
      }
    }
  }

  private pendingEntryIndex(dirKey: string, layout: CachedDirectoryLayout, name: string): number {
    if (layout.names.length <= LAYOUT_INDEX_MAP_THRESHOLD) {
      return layout.names.indexOf(name)
    }
    let indexMap = this.pendingNameIndices.get(dirKey)
    if (!indexMap) {
      indexMap = buildLayoutNameIndex(layout.names)
      this.pendingNameIndices.set(dirKey, indexMap)
    }
    return indexMap.get(name) ?? -1
  }

  private markUnsettled(path: string): void {
    this.unsettled.add(path)
    if (!this.reuse) {
      this.restatUnsettled.add(path)
    }
  }

  private isOverBudget(): boolean {
    return this.layouts.size > this.maxDirectories || this.totalCachedEntries > this.maxTotalEntries
  }

  private evictOverBudgetLayouts(): void {
    if (!this.isOverBudget()) {
      return
    }
    // Evict layout-only sidecar dirs before reusable dirs so file-stat reuse is protected.
    const tiers: readonly ((layout: CachedDirectoryLayout) => boolean)[] = [
      (layout) => layout.layoutOnly,
      (layout) => layout.statFlags === undefined,
      () => true
    ]
    for (const shouldEvict of tiers) {
      for (const [key, layout] of this.layouts) {
        if (!shouldEvict(layout)) {
          continue
        }
        this.layouts.delete(key)
        this.directories.delete(key)
        this.totalCachedEntries -= layout.names.length
        if (!this.isOverBudget()) {
          return
        }
      }
    }
  }

  private quietRow(path: string, allowDev0: boolean): QuietStat | undefined {
    if (this.unsettled.has(path)) {
      return undefined
    }
    const row = this.committed(path)
    // Device 0 (e.g. WSL 9P) reuses stats when inode is nonzero and the caller does not need nlink proof.
    const validId = row?.identity?.dev !== 0 || (allowDev0 && row.identity.ino !== 0)
    return row && isQuiet(row, this.quietBeforeMs) && validId ? row : undefined
  }
}

function sameDirectoryIdentity(a: DirectoryIdentity, b: DirectoryIdentity): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.mode === b.mode
  )
}

// Directory keys match dirname() of the paths the walk joins under them.
function directoryKey(path: string): string {
  return dirname(join(path, '-'))
}

function isQuiet(row: SessionCommittedStat, quietBeforeMs: number): row is QuietStat {
  return row.sizeBytes !== null && row.mtimeMs < quietBeforeMs
}

function matchesRow(row: SessionCommittedStat, file: SessionDiscoveredFile['file']): boolean {
  return (
    row.mtimeMs === file.mtimeMs &&
    row.sizeBytes === (file.sizeBytes ?? null) &&
    (!row.identity || (row.identity.dev === file.dev && row.identity.ino === file.ino))
  )
}
