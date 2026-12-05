import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import { PRIMARY_CHECKOUT_METADATA_FILES } from '../git/worktree-git-common-metadata-files'
import {
  diffGitCommon,
  diffPrimaryMetadata,
  type GitCommonSnapshot,
  type PrimaryMetadataSnapshot
} from '../git/worktree-git-common-snapshot-diff'
import {
  RECONCILIATION_POKE_SLICE,
  snapshotGitCommon,
  snapshotSignatures
} from '../git/worktree-git-common-snapshot'
import {
  WORKTREE_STAT_CAPACITY,
  type WorktreeStatQuery,
  type WorktreeStatResult
} from './worktree-stat-protocol'

type Checkpoint<T> = { revision: number; snapshot: T }
type Marker = { timely: Promise<string | null | undefined>; signature?: string | null }
const BG = BACKGROUND_WORKTREE_FS_PRIORITY.background

export class WorktreeStatQueries {
  private readonly gitCommon = new Map<number, Checkpoint<GitCommonSnapshot>>()
  private readonly gitPrimary = new Map<number, Checkpoint<PrimaryMetadataSnapshot>>()
  private readonly markers = new Map<string, Marker>()

  forget(owner: number): void {
    this.gitCommon.delete(owner)
    this.gitPrimary.delete(owner)
  }

  clear(): void {
    this.gitCommon.clear()
    this.gitPrimary.clear()
  }

  private async readGitCommon(
    query: Extract<WorktreeStatQuery, { type: 'git-common' }>,
    revision: number,
    signal?: AbortSignal,
    sliceSweep = false
  ): Promise<WorktreeStatResult> {
    const c = this.gitCommon.get(query.owner)
    const previous = c && c.revision === query.previous ? c.snapshot : undefined
    let dirGateMissed = false
    let rootStatMissing = false
    let pokeCursor = query.pokeCursor
    const allowFullScan = sliceSweep && query.reconcile && query.forceFullScan
    const slice: Parameters<typeof snapshotGitCommon>[8] =
      pokeCursor !== undefined && (!query.forceFullScan || allowFullScan)
        ? {
            limit: RECONCILIATION_POKE_SLICE,
            cursor: pokeCursor,
            allowFullScan,
            onNextCursor: (next) => void (pokeCursor = next)
          }
        : undefined
    const next = await snapshotGitCommon(
      query.commonDirPath,
      previous,
      query.includePrimary,
      query.forceFullScan,
      new Set(query.statusRefPaths),
      query.reconcile,
      query.reconcile ? () => void (dirGateMissed = true) : undefined,
      () => void (rootStatMissing = true),
      slice,
      signal
    )
    signal?.throwIfAborted()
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
      rootIdentity: next.worktreesDirIdentity,
      pokeCursor,
      sweepSlices: slice?.slices ?? fallbackSlices
    }
  }

  private async readFolderMarker(path: string, signal?: AbortSignal): Promise<string | null> {
    let marker = this.markers.get(path)
    if (!marker) {
      if (this.markers.size >= 16) {
        throw new Error(WORKTREE_STAT_CAPACITY)
      }
      const statGit = () =>
        stat(join(path, '.git')).then(
          (v) => `${v.mtimeMs}:${v.ctimeMs}:${v.ino}`,
          () => null
        )
      const read = withBackgroundWorktreeFsSlot(statGit, { priority: BG, scopeKey: path, signal })
      const pending: Marker = { timely: withTimeout(read, 2_000, undefined) }
      this.markers.set(path, pending)
      void read.then(
        (sig) => void (pending.signature = sig),
        () => void this.markers.delete(path)
      )
      marker = pending
    }
    const signature = marker.signature === undefined ? await marker.timely : marker.signature
    if (signature !== undefined) {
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
      const statusRefPaths = new Set(query.statusRefPaths)
      const paths = [
        ...(query.includePrimary
          ? PRIMARY_CHECKOUT_METADATA_FILES.map((n) => join(query.commonDirPath, n))
          : []),
        ...statusRefPaths
      ]
      const signatures = await withBackgroundWorktreeFsSlot(
        () => snapshotSignatures(paths, undefined, signal),
        { priority: BG, scopeKey: query.commonDirPath, signal }
      )
      signal?.throwIfAborted()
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
      const opts = { scopeKey: dirname(query.path), priority: BG, signal }
      const v = await withBackgroundWorktreeFsSlot(() => stat(query.path), opts).catch(() => null)
      return { type: query.type, exists: v?.isDirectory() ?? false }
    }
    const live = new Set(query.paths)
    this.markers.forEach((m, p) => {
      if (m.signature !== undefined && !live.has(p)) {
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
