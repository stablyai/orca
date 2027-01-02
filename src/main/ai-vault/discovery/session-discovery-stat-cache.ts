import type { Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import type { FileWithMtime } from '../session-scanner-types'
import type { DirectoryIdentity } from './session-file-observation'

export type SessionDiscoveredFile = {
  file: Omit<FileWithMtime, 'modifiedAt'>
  sidecarPath?: string
}

/** The stat a file was last indexed with; the owner already retains it, so the cache copies nothing. */
export type SessionCommittedStat = {
  mtimeMs: number
  sizeBytes: number | null
  identity: { dev: number; ino: number } | null
}

const DIR_ENTRY_OTHER = 0
export const DIR_ENTRY_FILE = 1
export const DIR_ENTRY_DIR = 2

export type CachedDirectoryLayout = {
  readonly dev: number
  readonly ino: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly mode: number
  readonly observedAt: number
  readonly names: readonly string[]
  readonly kinds: Uint8Array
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
 * Lets a walk reuse the committed stat of a quiet file and the listing of an unchanged native
 * directory. Directory mtimes expose creates, deletes and atomic renames; an in-place write to a
 * quiet file waits for the owner's next complete restat.
 */
export class SessionDiscoveryStatCache {
  /** One baseline per probed directory (native layouts and multi-file mtime probes). */
  private readonly directories = new Map<string, DirectoryObservation>()
  /** Directory observations of the running pass; an unfinished pass must not mark them seen. */
  private readonly pending = new Map<string, DirectoryObservation | null>()
  /** Probed directories unchanged since their baseline; only their files reuse stats this pass. */
  private readonly unchanged = new Set<string>()
  /** Cached raw entries for native directories with nonzero (dev, ino). */
  private readonly layouts = new Map<string, CachedDirectoryLayout>()
  /** Layout updates of the running pass; committed only in endPass(). */
  private readonly pendingLayouts = new Map<string, CachedDirectoryLayout | null>()
  /** Directories whose entries were verified during this pass (fresh readdir or matched stat). */
  private readonly verifiedLayouts = new Set<string>()
  /** Native dirs reporting dev=0 or ino=0; skip layout seeding until the next full restat. */
  private readonly uncacheableLayouts = new Set<string>()
  /** Sum of `layout.names.length` across `this.layouts` for bounded memory. */
  private totalCachedEntries = 0
  /** Files whose last stat failed or differed from their committed row stay restat until it matches. */
  private unsettled = new Set<string>()
  /** A complete restat rebuilds `unsettled` here so vanished paths are not retained. */
  private readonly restatUnsettled = new Set<string>()
  /** Files last modified before this count as quiet. */
  private quietBeforeMs = Number.NEGATIVE_INFINITY
  /** A complete restat reuses no cached listings or stats; it refreshes directory baselines. */
  private reuse = false

  constructor(private readonly committed: (path: string) => SessionCommittedStat | undefined) {}

  get isReusing(): boolean {
    return this.reuse
  }

  beginPass(quietBeforeMs: number, reuse: boolean): void {
    this.quietBeforeMs = quietBeforeMs
    this.reuse = reuse
    this.unchanged.clear()
    this.pending.clear()
    this.pendingLayouts.clear()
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
        this.layouts.set(path, layout)
        this.totalCachedEntries += layout.names.length
      }
    }
    while (
      this.layouts.size > MAX_CACHED_DIRECTORIES ||
      this.totalCachedEntries > MAX_TOTAL_CACHED_ENTRIES
    ) {
      const oldest = this.layouts.entries().next().value
      if (!oldest) {
        break
      }
      this.layouts.delete(oldest[0])
      this.totalCachedEntries -= oldest[1].names.length
    }
    this.pending.clear()
    this.pendingLayouts.clear()
    this.verifiedLayouts.clear()
    this.unchanged.clear()
  }

  canProbeDirectoryLayout(path: string): boolean {
    if (!this.reuse) {
      return false
    }
    const key = directoryKey(path)
    const observation = this.directories.get(key)
    return this.layouts.has(key) && observation !== undefined && observation.skip === 0
  }

  canSeedDirectoryLayout(path: string, entryCount: number): boolean {
    if (entryCount > MAX_CACHED_ENTRIES_PER_DIRECTORY) {
      return false
    }
    const key = directoryKey(path)
    if (this.uncacheableLayouts.has(key)) {
      return false
    }
    if (!this.reuse) {
      return true
    }
    const observation = this.directories.get(key)
    return (!this.layouts.has(key) || observation === undefined) && (observation?.skip ?? 0) === 0
  }

  reuseDirectoryLayout(
    path: string,
    identity: DirectoryIdentity
  ): CachedDirectoryLayout | undefined {
    if (!this.reuse || identity.dev === 0 || identity.ino === 0) {
      return undefined
    }
    const key = directoryKey(path)
    const layout = this.layouts.get(key)
    if (
      !layout ||
      layout.dev !== identity.dev ||
      layout.ino !== identity.ino ||
      layout.mtimeMs !== identity.mtimeMs ||
      layout.ctimeMs !== identity.ctimeMs ||
      layout.mode !== identity.mode ||
      layout.observedAt - layout.mtimeMs < DIRECTORY_MTIME_GRANULARITY_MS
    ) {
      return undefined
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
    observedAt: number
  ): void {
    const key = directoryKey(path)
    if (identity.dev === 0 || identity.ino === 0) {
      this.uncacheableLayouts.add(key)
      this.evictDirectoryLayout(path)
      this.observeDirectory(path, identity.mtimeMs, observedAt)
      return
    }
    if (entries.length > MAX_CACHED_ENTRIES_PER_DIRECTORY) {
      this.evictDirectoryLayout(path)
      this.observeDirectory(path, identity.mtimeMs, observedAt)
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
    this.pendingLayouts.set(key, {
      dev: identity.dev,
      ino: identity.ino,
      mtimeMs: identity.mtimeMs,
      ctimeMs: identity.ctimeMs,
      mode: identity.mode,
      observedAt,
      names,
      kinds
    })
    this.observeDirectory(path, identity.mtimeMs, observedAt)
    this.verifiedLayouts.add(key)
  }

  evictDirectoryLayout(path: string): void {
    const key = directoryKey(path)
    this.pendingLayouts.set(key, null)
    this.verifiedLayouts.delete(key)
  }

  /** Entry names verified on disk during this pass, reused by retirement without re-reading. */
  verifiedDirectoryNames(path: string): ReadonlySet<string> | undefined {
    const key = directoryKey(path)
    if (!this.verifiedLayouts.has(key)) {
      return undefined
    }
    const layout = this.pendingLayouts.has(key)
      ? this.pendingLayouts.get(key)
      : this.layouts.get(key)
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
  observeDirectory(path: string, mtimeMs: number | null, observedAt = Date.now()): void {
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
    }
  }

  reusable(path: string, allowDev0 = false): SessionDiscoveredFile | undefined {
    if (!this.reuse || this.unchanged.size === 0 || !this.unchanged.has(dirname(path))) {
      return undefined
    }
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

  /** Record a fresh stat; null means it failed. */
  observed(path: string, observation: SessionDiscoveredFile | null): void {
    const row = this.committed(path)
    if (!observation || (row && !matchesRow(row, observation.file))) {
      // A deferred read of a changed file must not be skipped by reusing its stale row next pass.
      this.unsettled.add(path)
      if (!this.reuse) {
        this.restatUnsettled.add(path)
      }
    } else if (this.unsettled.size > 0) {
      this.unsettled.delete(path)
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
