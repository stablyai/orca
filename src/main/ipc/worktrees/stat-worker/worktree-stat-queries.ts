import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import {
  diffPrimaryMetadata,
  snapshotPrimaryCheckoutMetadata,
  type PrimaryMetadataSnapshot
} from '../git/worktree-git-common-primary-snapshot'
import { diffGitCommon, type GitCommonSnapshot } from '../git/worktree-git-common-snapshot-diff'
import { RECONCILIATION_POKE_SLICE, snapshotGitCommon } from '../git/worktree-git-common-snapshot'
import type { WorktreeStatQuery, WorktreeStatResult } from './worktree-stat-protocol'

type Checkpoint<T> = { revision: number; snapshot: T }
type Marker = { timely: Promise<string | null | undefined>; signature?: string | null }

export class WorktreeStatQueries {
  private readonly gitCommon = new Map<number, Checkpoint<GitCommonSnapshot>>()
  private readonly gitPrimary = new Map<number, Checkpoint<PrimaryMetadataSnapshot>>()
  private readonly markers = new Map<string, Marker>()

  forget(owner: number): void {
    this.gitCommon.delete(owner)
    this.gitPrimary.delete(owner)
  }

  private async readGitCommon(
    query: Extract<WorktreeStatQuery, { type: 'git-common' }>,
    revision: number,
    signal?: AbortSignal
  ): Promise<WorktreeStatResult> {
    const checkpoint = this.gitCommon.get(query.owner)
    const previous = checkpoint?.revision === query.previous ? checkpoint?.snapshot : undefined
    let dirGateMissed = false
    let rootStatMissing = false
    let pokeCursor = query.pokeCursor
    const next = await snapshotGitCommon(
      query.commonDirPath,
      previous,
      query.includePrimary,
      query.forceFullScan,
      new Set(query.statusRefPaths),
      query.reconcile,
      query.reconcile
        ? () => {
            dirGateMissed = true
          }
        : undefined,
      () => {
        rootStatMissing = true
      },
      pokeCursor === undefined
        ? undefined
        : {
            limit: RECONCILIATION_POKE_SLICE,
            cursor: pokeCursor,
            onNextCursor: (nextCursor) => {
              pokeCursor = nextCursor
            }
          },
      signal
    )
    signal?.throwIfAborted()
    this.gitCommon.set(query.owner, { revision, snapshot: next })
    return {
      type: query.type,
      events: previous ? diffGitCommon(query.commonDirPath, previous, next) : [],
      revision,
      reset: !previous && query.previous !== undefined,
      didFullScan: next.didFullScan,
      dirGateMissed,
      rootMissing: next.worktreesDirSignature === 'missing',
      rootStatMissing,
      rootIdentity: next.worktreesDirIdentity,
      pokeCursor
    }
  }

  private async readFolderMarker(path: string, signal?: AbortSignal): Promise<string | null> {
    let marker = this.markers.get(path)
    if (!marker) {
      if (this.markers.size >= 16) {
        return null
      }
      const read = withBackgroundWorktreeFsSlot(
        async () => {
          try {
            const value = await stat(join(path, '.git'))
            return `${value.mtimeMs}:${value.ctimeMs}:${value.ino}`
          } catch {
            return null
          }
        },
        { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background, scopeKey: path, signal }
      )
      const pending: Marker = { timely: withTimeout(read, 2_000, undefined) }
      this.markers.set(path, pending)
      void read.then(
        (signature) => {
          pending.signature = signature
        },
        () => this.markers.delete(path)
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
    signal?: AbortSignal
  ): Promise<WorktreeStatResult> {
    switch (query.type) {
      case 'git-common':
        return this.readGitCommon(query, revision, signal)
      case 'git-primary': {
        const checkpoint = this.gitPrimary.get(query.owner)
        const previous = checkpoint?.revision === query.previous ? checkpoint?.snapshot : undefined
        const snapshot = await snapshotPrimaryCheckoutMetadata(
          query.commonDirPath,
          query.statusRefPaths,
          query.includePrimary,
          signal
        )
        signal?.throwIfAborted()
        this.gitPrimary.set(query.owner, { revision, snapshot })
        return {
          type: query.type,
          events: previous ? diffPrimaryMetadata(previous, snapshot) : [],
          revision,
          reset: !previous && query.previous !== undefined
        }
      }
      case 'directory': {
        try {
          const value = await withBackgroundWorktreeFsSlot(() => stat(query.path), {
            scopeKey: dirname(query.path),
            priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
            signal
          })
          return { type: query.type, exists: value.isDirectory() }
        } catch {
          return { type: query.type, exists: false }
        }
      }
      case 'folder-markers': {
        const live = new Set(query.paths)
        for (const [path, marker] of this.markers) {
          if (marker.signature !== undefined && !live.has(path)) {
            this.markers.delete(path)
          }
        }
        const signatures = await mapWithConcurrency(
          query.paths,
          BACKGROUND_WORKTREE_FS_CONCURRENCY,
          async (path, index): Promise<[number, string] | null> => {
            signal?.throwIfAborted()
            const signature = await this.readFolderMarker(path, signal)
            return signature === null ? null : [index, signature]
          }
        )
        return { type: query.type, signatures: signatures.filter((value) => value !== null) }
      }
    }
  }
}
