import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { BACKGROUND_WORKTREE_FS_CONCURRENCY } from '../../../lib/worktree-background-fs-semaphore'
import {
  diffPrimaryMetadata,
  snapshotPrimaryCheckoutMetadata,
  type PrimaryMetadataSnapshot
} from '../git/worktree-git-common-primary-snapshot'
import { diffGitCommon, type GitCommonSnapshot } from '../git/worktree-git-common-snapshot-diff'
import { RECONCILIATION_POKE_SLICE, snapshotGitCommon } from '../git/worktree-git-common-snapshot'
import type { WorktreeStatQuery, WorktreeStatResult } from './worktree-stat-protocol'

async function readGitCommon(query: Extract<WorktreeStatQuery, { type: 'git-common' }>) {
  const previous: GitCommonSnapshot | undefined = query.previous && deserialize(query.previous)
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
        }
  )
  return {
    type: query.type,
    events: previous ? diffGitCommon(query.commonDirPath, previous, next) : [],
    didFullScan: next.didFullScan,
    dirGateMissed,
    rootMissing: next.worktreesDirSignature === 'missing',
    rootStatMissing,
    pokeCursor,
    snapshot: serialize(next)
  }
}

async function readFolderMarkers(paths: readonly string[]): Promise<[number, string][]> {
  const signatures = await mapWithConcurrency(
    paths,
    BACKGROUND_WORKTREE_FS_CONCURRENCY,
    async (path, index): Promise<[number, string] | null> => {
      try {
        const marker = await stat(join(path, '.git'))
        return [index, `${marker.mtimeMs}:${marker.ctimeMs}:${marker.ino}`]
      } catch {
        return null
      }
    }
  )
  return signatures.filter((signature) => signature !== null)
}

export async function runWorktreeStatQuery(query: WorktreeStatQuery): Promise<WorktreeStatResult> {
  switch (query.type) {
    case 'git-common':
      return readGitCommon(query)
    case 'git-primary': {
      const previous: PrimaryMetadataSnapshot | undefined =
        query.previous && deserialize(query.previous)
      const snapshot = await snapshotPrimaryCheckoutMetadata(
        query.commonDirPath,
        query.statusRefPaths,
        query.includePrimary
      )
      return {
        type: query.type,
        events: previous ? diffPrimaryMetadata(previous, snapshot) : [],
        snapshot: serialize(snapshot)
      }
    }
    case 'directory': {
      try {
        return { type: query.type, exists: (await stat(query.path)).isDirectory() }
      } catch {
        return { type: query.type, exists: false }
      }
    }
    case 'folder-markers':
      return { type: query.type, signatures: await readFolderMarkers(query.paths) }
  }
}
