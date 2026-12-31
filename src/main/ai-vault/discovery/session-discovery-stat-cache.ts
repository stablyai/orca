import type { Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import type { FileWithMtime } from '../session-scanner-types'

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

/** Directory stat identity used to verify cached pure-file leaf listings and quiet directories. */
export type DirectoryStamp = {
  mtimeMs: number
  dev: number
  ino: number
  ctimeMs?: number
}

/** `skip` counts the passes left before a directory that keeps changing is probed again. */
type DirectoryObservation = {
  mtimeMs: number
  observedAt: number
  changes: number
  skip: number
  ctimeMs?: number
  dev?: number
  ino?: number
  /** Cached listing for a pure-file (symlink-free, child-dir-free) leaf directory. */
  entries?: readonly Dirent[]
}

type QuietStat = SessionCommittedStat & { sizeBytes: number }

// A directory changed this close to its observation may change again within the same mtime tick.
export const DIRECTORY_MTIME_GRANULARITY_MS = 2_000
// A directory that changes between probes saves nothing, so its probes back off to about one per sweep.
const DIRECTORY_PROBE_BACKOFF_MAX_PASSES = 15
// Cap retained per-directory listings so giant flat folders do not pin large Dirent arrays in memory.
const MAX_CACHED_LEAF_ENTRIES = 256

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
  /** Files whose last stat failed or differed from their committed row stay restat until it matches. */
  private unsettled = new Set<string>()
  /** A complete restat rebuilds `unsettled` here so vanished paths are not retained. */
  private readonly restatUnsettled = new Set<string>()
  /** Files last modified before this count as quiet. */
  private quietBeforeMs = Number.NEGATIVE_INFINITY
  /** A complete restat reuses nothing and probes nothing; it keeps the baselines of directories it lists. */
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
    this.restatUnsettled.clear()
  }

  /** Call only after the pass finished walking; an aborted walk leaves its directories unseen. */
  endPass(): void {
    if (!this.reuse) {
      // A complete restat listed every directory and stat every file, so drop what it did not see.
      this.directories.clear()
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
    this.pending.clear()
    this.unchanged.clear()
  }

  /** True when a prior pure-file leaf listing can be verified by stamp before calling readdir. */
  canProbeCachedDirectory(path: string): boolean {
    if (!this.reuse) {
      return false
    }
    const previous = this.directories.get(directoryKey(path))
    if (
      !previous?.entries ||
      previous.skip > 0 ||
      previous.ctimeMs === undefined ||
      previous.dev === undefined ||
      previous.ino === undefined ||
      previous.observedAt - previous.mtimeMs < DIRECTORY_MTIME_GRANULARITY_MS
    ) {
      return false
    }
    return this.hasQuietEntry(path, previous.entries)
  }

  /** Reuse cached leaf entries when identity, mtime and ctime all match; returns undefined on a miss. */
  reuseDirectoryEntries(path: string, stamp: DirectoryStamp | null): readonly Dirent[] | undefined {
    if (!this.reuse || stamp === null) {
      return undefined
    }
    const key = directoryKey(path)
    const previous = this.directories.get(key)
    if (
      !previous?.entries ||
      previous.skip > 0 ||
      previous.observedAt - previous.mtimeMs < DIRECTORY_MTIME_GRANULARITY_MS ||
      !matchesDirectoryStamp(previous, stamp)
    ) {
      return undefined
    }
    this.unchanged.add(key)
    this.pending.set(key, {
      mtimeMs: stamp.mtimeMs,
      ctimeMs: stamp.ctimeMs,
      dev: stamp.dev,
      ino: stamp.ino,
      observedAt: previous.observedAt,
      changes: 0,
      skip: 0,
      entries: previous.entries
    })
    return previous.entries
  }

  /** Probe a directory only when it can save more syscalls than the probe costs. */
  wantsDirectoryMtime(path: string, entries: readonly Dirent[]): boolean {
    if (!this.reuse || (this.directories.get(directoryKey(path))?.skip ?? 0) > 0) {
      return false
    }
    // Pure-file leaf directories skip both readdir and file stats next pass, so 1 quiet file pays off.
    const requiredQuiet = isCacheableLeafEntries(entries) ? 1 : 2
    let quiet = 0
    for (const entry of entries) {
      if (entry.isFile() && this.quietRow(join(path, entry.name)) && ++quiet >= requiredQuiet) {
        return true
      }
    }
    return false
  }

  /** Call after listing; a null stamp (unprobed or unreadable) leaves the entries to be restat. */
  observeDirectory(
    path: string,
    stamp: number | DirectoryStamp | null,
    entries?: readonly Dirent[],
    listedAt?: number
  ): void {
    const key = directoryKey(path)
    const previous = this.directories.get(key)
    if (stamp === null) {
      if (!previous) {
        return
      }
      // Keep the stamp baseline across unprobed fresh reads, but always discard cached Dirents.
      const { entries: _discarded, ...baseline } = previous
      if (!this.reuse) {
        this.pending.set(key, baseline)
      } else {
        this.pending.set(key, previous.skip > 0 ? { ...baseline, skip: previous.skip - 1 } : null)
      }
      return
    }
    // Use the listing start time when supplied so a delayed stat cannot bind a stale listing to a newer stamp.
    const observedAt = listedAt ?? Date.now()
    const mtimeMs = typeof stamp === 'number' ? stamp : stamp.mtimeMs
    const fullStamp = typeof stamp === 'number' ? null : stamp
    // The granularity guard also covers a change between the listing and this later stat.
    const unchanged =
      previous !== undefined &&
      previous.observedAt - previous.mtimeMs >= DIRECTORY_MTIME_GRANULARITY_MS &&
      (fullStamp !== null
        ? matchesDirectoryStamp(previous, fullStamp)
        : previous.mtimeMs === mtimeMs)
    // Any probe that grants no reuse counts, including mtimes too close to or after their observation.
    const changes = previous && !unchanged ? previous.changes + 1 : 0
    const usableStamp = fullStamp !== null && hasUsableDirIdentity(fullStamp.dev, fullStamp.ino)
    // Require both mtime and ctime to predate the listing start time by the granularity window so a
    // change (or mtime reset) between readdir and a delayed stat can never bind stale entries.
    const cacheable =
      usableStamp &&
      fullStamp.ctimeMs !== undefined &&
      entries !== undefined &&
      isCacheableLeafEntries(entries) &&
      observedAt - fullStamp.mtimeMs >= DIRECTORY_MTIME_GRANULARITY_MS &&
      observedAt - fullStamp.ctimeMs >= DIRECTORY_MTIME_GRANULARITY_MS
    this.pending.set(key, {
      mtimeMs,
      observedAt,
      changes,
      skip: Math.min(2 ** changes - 1, DIRECTORY_PROBE_BACKOFF_MAX_PASSES),
      ...(usableStamp
        ? {
            dev: fullStamp.dev,
            ino: fullStamp.ino,
            ...(fullStamp.ctimeMs !== undefined ? { ctimeMs: fullStamp.ctimeMs } : {})
          }
        : {}),
      ...(cacheable ? { entries } : {})
    })
    if (unchanged) {
      this.unchanged.add(key)
    }
  }

  reusable(path: string): SessionDiscoveredFile | undefined {
    if (!this.reuse || this.unchanged.size === 0 || !this.unchanged.has(dirname(path))) {
      return undefined
    }
    const row = this.quietRow(path)
    if (!row) {
      return undefined
    }
    return {
      file: {
        path,
        mtimeMs: row.mtimeMs,
        sizeBytes: row.sizeBytes,
        sidecar: 'none',
        // Rows lack link counts; only synthesize a possible hardlink when dev is non-zero so
        // dev=0 filesystems (e.g. Windows WSL 9P) never risk cross-volume hardlink collisions
        // while still preserving (dev, ino) cursor continuity.
        ...(row.identity
          ? row.identity.dev !== 0
            ? { dev: row.identity.dev, ino: row.identity.ino, nlink: 2 }
            : { dev: row.identity.dev, ino: row.identity.ino }
          : {})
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

  private hasQuietEntry(path: string, entries: readonly Dirent[]): boolean {
    for (const entry of entries) {
      if (entry.isFile() && this.quietRow(join(path, entry.name))) {
        return true
      }
    }
    return false
  }

  private quietRow(path: string): QuietStat | undefined {
    if (this.unsettled.has(path)) {
      return undefined
    }
    const row = this.committed(path)
    // Reject synthetic (0, 0) identities, while allowing dev=0 with a real non-zero inode (e.g. Windows WSL 9P).
    const usableIdentity =
      !row?.identity || hasUsableDirIdentity(row.identity.dev, row.identity.ino)
    return row && isQuiet(row, this.quietBeforeMs) && usableIdentity ? row : undefined
  }
}

function hasUsableDirIdentity(dev: number, ino: number): boolean {
  return dev !== 0 || ino !== 0
}

function matchesDirectoryStamp(previous: DirectoryObservation, stamp: DirectoryStamp): boolean {
  return (
    hasUsableDirIdentity(stamp.dev, stamp.ino) &&
    previous.dev === stamp.dev &&
    previous.ino === stamp.ino &&
    previous.mtimeMs === stamp.mtimeMs &&
    (previous.ctimeMs === undefined && stamp.ctimeMs === undefined
      ? true
      : previous.ctimeMs === stamp.ctimeMs)
  )
}

function isCacheableLeafEntries(entries: readonly Dirent[]): boolean {
  if (entries.length === 0 || entries.length > MAX_CACHED_LEAF_ENTRIES) {
    return false
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      return false
    }
  }
  return true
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
