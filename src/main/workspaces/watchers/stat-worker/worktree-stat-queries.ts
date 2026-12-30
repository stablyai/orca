import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import { PRIMARY_CHECKOUT_METADATA_FILES } from '../git-directory/worktree-git-common-metadata-files'
import {
  diffGitCommon,
  diffPrimaryMetadata,
  type GitCommonSnapshot,
  type PrimaryMetadataSnapshot
} from '../git-directory/worktree-git-common-snapshot-diff'
import {
  RECONCILIATION_POKE_SLICE,
  snapshotGitCommon,
  snapshotSignatures
} from '../git-directory/worktree-git-common-snapshot'
import {
  WORKTREE_STAT_CAPACITY,
  type WorktreeStatQuery,
  type WorktreeStatResult
} from './worktree-stat-protocol'
import {
  buildMissingGitCommonResult,
  buildMissingGitPrimaryResult,
  isPathMissingOnDisk,
  MissingPathBackoff
} from './worktree-stat-missing-backoff'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

type Checkpoint<T> = { revision: number; snapshot: T }
type Marker = {
  timely: Promise<string | null | undefined>
  sig?: string | null
  ac: AbortController
}

const BG = BACKGROUND_WORKTREE_FS_PRIORITY.background
const bgSlot = (scopeKey: string, signal?: AbortSignal) => ({
  priority: BG,
  scopeKey,
  signal,
  boundStallReleases: true
})
// Cap healthy 0-worktree existence polls at 15s so the first linked worktree upgrades promptly; deleted repos inherit the 60s common-dir cap.
const MISSING_DIR_BACKOFF_MAX_MS = 15_000

export class WorktreeStatQueries {
  private readonly gitCommon = new Map<number, Checkpoint<GitCommonSnapshot>>()
  private readonly gitPrimary = new Map<number, Checkpoint<PrimaryMetadataSnapshot>>()
  private readonly markers = new Map<string, Marker>()
  private readonly missingCommonDirs = new MissingPathBackoff()
  private readonly missingDirs = new MissingPathBackoff(MISSING_DIR_BACKOFF_MAX_MS)
  private readonly missingFolderMarkers = new MissingPathBackoff()

  forget(owner: number): void {
    this.gitCommon.delete(owner)
    this.gitPrimary.delete(owner)
  }

  clear(): void {
    this.gitCommon.clear()
    this.gitPrimary.clear()
    this.markers.forEach((marker, path) => (marker.ac.abort(), this.markers.delete(path)))
    this.missingCommonDirs.clear()
    this.missingDirs.clear()
    this.missingFolderMarkers.clear()
  }

  private async checkKnownMissingCommonDir(
    commonDirPath: string,
    forceProbe: boolean,
    signal?: AbortSignal
  ): Promise<'backed-off' | 'still-missing' | 'present'> {
    if (!this.missingCommonDirs.has(commonDirPath)) {
      return 'present'
    }
    if (!forceProbe && this.missingCommonDirs.isBackedOff(commonDirPath)) {
      signal?.throwIfAborted()
      return 'backed-off'
    }
    const stillMissing = await isPathMissingOnDisk(commonDirPath, commonDirPath, signal)
    signal?.throwIfAborted()
    if (stillMissing) {
      this.missingCommonDirs.recordMissing(commonDirPath)
      return 'still-missing'
    }
    this.missingCommonDirs.delete(commonDirPath)
    return 'present'
  }

  private async readGitCommon(
    query: Extract<WorktreeStatQuery, { type: 'git-common' }>,
    revision: number,
    signal?: AbortSignal,
    sliceSweep = false
  ): Promise<WorktreeStatResult> {
    const c = this.gitCommon.get(query.owner)
    const previous = c && c.revision === query.previous ? c.snapshot : undefined
    const missingState = await this.checkKnownMissingCommonDir(
      query.commonDirPath,
      query.forceFullScan,
      signal
    )
    if (missingState !== 'present') {
      const { snapshot, result } = buildMissingGitCommonResult(
        query,
        previous,
        revision,
        missingState === 'still-missing' && query.forceFullScan
      )
      this.gitCommon.set(query.owner, { revision, snapshot })
      return result
    }
    let dirGateMissed = false
    let rootStatMissing = false
    let commonDirMissing = false
    let pokeCursor = query.pokeCursor
    const allowFullScan = sliceSweep && query.reconcile && query.forceFullScan
    const slice: Parameters<typeof snapshotGitCommon>[0]['pokeSlice'] =
      pokeCursor !== undefined && (!query.forceFullScan || allowFullScan)
        ? {
            limit: RECONCILIATION_POKE_SLICE,
            cursor: pokeCursor,
            allowFullScan,
            onNextCursor: (next) => void (pokeCursor = next)
          }
        : undefined
    const next = await snapshotGitCommon({
      commonDirPath: query.commonDirPath,
      previous,
      includePrimary: query.includePrimary,
      forceFullScan: query.forceFullScan,
      statusRefPaths: new Set(query.statusRefPaths),
      statInPlaceLeaves: query.reconcile,
      onDirGateMiss: query.reconcile ? () => void (dirGateMissed = true) : undefined,
      onRootMissing: () => void (rootStatMissing = true),
      pokeSlice: slice,
      signal
    })
    signal?.throwIfAborted()
    if (
      rootStatMissing &&
      next.entries.size === 0 &&
      next.primarySignatures.size === 0 &&
      next.statusRefSignatures.size === 0
    ) {
      commonDirMissing = await isPathMissingOnDisk(query.commonDirPath, query.commonDirPath, signal)
      signal?.throwIfAborted()
      if (commonDirMissing) {
        this.missingCommonDirs.recordMissing(query.commonDirPath)
      }
    }
    this.gitCommon.set(query.owner, { revision, snapshot: next })
    const fallbackSlices =
      sliceSweep && next.entries.size > RECONCILIATION_POKE_SLICE
        ? Math.ceil(next.entries.size / RECONCILIATION_POKE_SLICE)
        : undefined
    return {
      type: query.type,
      events: previous ? diffGitCommon(query.commonDirPath, previous, next) : [],
      revision,
      reset: !previous && query.previous !== undefined,
      didFullScan: next.didFullScan,
      dirGateMissed,
      rootStatMissing,
      ...(commonDirMissing ? { commonDirMissing: true } : {}),
      rootIdentity: next.worktreesDirIdentity,
      pokeCursor,
      sweepSlices: slice?.slices ?? fallbackSlices
    }
  }

  private async readFolderMarker(path: string, signal?: AbortSignal): Promise<string | null> {
    let marker = this.markers.get(path)
    if (marker && marker.sig !== undefined) {
      this.markers.delete(path)
      if (marker.sig !== null) {
        return marker.sig
      }
      marker = undefined
    }
    if (this.missingFolderMarkers.isBackedOff(path)) {
      return null
    }
    if (!marker) {
      if (this.markers.size >= 16) {
        throw new Error(WORKTREE_STAT_CAPACITY)
      }
      const statGit = () =>
        stat(join(path, '.git')).then(
          (v) => (this.missingFolderMarkers.delete(path), `${v.mtimeMs}:${v.ctimeMs}:${v.ino}`),
          (e) => (isDefinitiveAbsence(e) && this.missingFolderMarkers.recordMissing(path), null)
        )
      const ac = new AbortController()
      const s = signal ? AbortSignal.any([signal, ac.signal]) : ac.signal
      const read = withBackgroundWorktreeFsSlot(statGit, bgSlot(path, s))
      const pending: Marker = { timely: withTimeout(read, 2_000, undefined), ac }
      this.markers.set(path, pending)
      void read.then(
        (v) => (
          (pending.sig = v),
          v === null && this.markers.get(path) === pending && this.markers.delete(path)
        ),
        () => this.markers.get(path) === pending && this.markers.delete(path)
      )
      marker = pending
    }
    const signature = marker.sig === undefined ? await marker.timely : marker.sig
    if (signature !== undefined && this.markers.get(path) === marker) {
      this.markers.delete(path)
    }
    return signature ?? null
  }

  async run(
    query: WorktreeStatQuery,
    revision: number,
    signal?: AbortSignal,
    sliceSweep = false
  ): Promise<WorktreeStatResult> {
    if (query.type === 'git-common') {
      return this.readGitCommon(query, revision, signal, sliceSweep)
    }
    if (query.type === 'git-primary') {
      const c = this.gitPrimary.get(query.owner)
      const previous = c && c.revision === query.previous ? c.snapshot : undefined
      const missingState = await this.checkKnownMissingCommonDir(query.commonDirPath, false, signal)
      if (missingState !== 'present') {
        const { snapshot, result } = buildMissingGitPrimaryResult(query, previous, revision)
        this.gitPrimary.set(query.owner, { revision, snapshot })
        return result
      }
      const statusRefPaths = new Set(query.statusRefPaths)
      const paths = [
        ...(query.includePrimary
          ? PRIMARY_CHECKOUT_METADATA_FILES.map((n) => join(query.commonDirPath, n))
          : []),
        ...statusRefPaths
      ]
      const signatures = await withBackgroundWorktreeFsSlot(
        () => snapshotSignatures(paths, undefined, signal),
        bgSlot(query.commonDirPath, signal)
      )
      signal?.throwIfAborted()
      if (query.includePrimary && paths.length > 0 && signatures.size === 0) {
        const commonMissing = await isPathMissingOnDisk(
          query.commonDirPath,
          query.commonDirPath,
          signal
        )
        signal?.throwIfAborted()
        if (commonMissing) {
          this.missingCommonDirs.recordMissing(query.commonDirPath)
        }
      }
      const snapshot = { signatures, statusRefPaths }
      this.gitPrimary.set(query.owner, { revision, snapshot })
      return {
        type: query.type,
        events: previous ? diffPrimaryMetadata(previous, snapshot) : [],
        revision,
        reset: !previous && query.previous !== undefined
      }
    }
    if (query.type === 'directory') {
      if (
        this.missingCommonDirs.isBackedOff(dirname(query.path)) ||
        this.missingDirs.isBackedOff(query.path)
      ) {
        signal?.throwIfAborted()
        return { type: query.type, exists: false }
      }
      try {
        const v = await withBackgroundWorktreeFsSlot(
          () => stat(query.path),
          bgSlot(dirname(query.path), signal)
        )
        this.missingDirs.delete(query.path)
        return { type: query.type, exists: v.isDirectory() }
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          this.missingDirs.recordMissing(query.path)
        }
        return { type: query.type, exists: false }
      }
    }
    const live = new Set(query.paths)
    this.markers.forEach((m, p) => {
      if (!live.has(p)) {
        m.ac.abort()
        this.markers.delete(p)
      }
    })
    const sigs = await mapWithConcurrency(
      query.paths,
      BACKGROUND_WORKTREE_FS_CONCURRENCY,
      async (path, index): Promise<[number, string] | null> => {
        signal?.throwIfAborted()
        const sig = await this.readFolderMarker(path, signal)
        return sig === null ? null : [index, sig]
      }
    )
    return { type: query.type, signatures: sigs.filter((v) => v !== null) }
  }
}
