import { stat } from 'node:fs/promises'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import {
  diffGitCommon,
  diffPrimaryMetadata,
  type GitCommonSnapshot,
  type PrimaryMetadataSnapshot
} from '../git-directory/worktree-git-common-snapshot-diff'
import type { WorktreeStatQuery, WorktreeStatResult } from './worktree-stat-protocol'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'

type MissingBackoffEntry = { misses: number; lastMissAt: number; retryAt: number }

const BG = BACKGROUND_WORKTREE_FS_PRIORITY.background
const MISSING_BACKOFF_INITIAL_MS = 5_000
const MISSING_BACKOFF_MAX_MS = 60_000
const MISSING_BACKOFF_MAX_EXPONENT = 4
const MAX_MISSING_BACKOFF_ENTRIES = 4_096

/** Bounded exponential backoff for paths that returned ENOENT/ENOTDIR so deleted trees stop hammering stat(). */
export class MissingPathBackoff {
  private readonly entries = new Map<string, MissingBackoffEntry>()
  private readonly maxMs: number

  constructor(maxMs = MISSING_BACKOFF_MAX_MS) {
    this.maxMs = maxMs
  }

  has(targetPath: string): boolean {
    return this.entries.has(targetPath)
  }

  pathsAround(path: string): string[] {
    return [...this.entries.keys()].filter((missing) => isPathInsideOrEqual(missing, path))
  }

  isBackedOff(targetPath: string): boolean {
    const entry = this.entries.get(targetPath)
    if (!entry) {
      return false
    }
    const now = Date.now()
    return now >= entry.lastMissAt && now < entry.retryAt
  }

  recordMissing(targetPath: string): void {
    const now = Date.now()
    const prev = this.entries.get(targetPath)
    const misses = (prev?.misses ?? 0) + 1
    const delayMs = Math.min(
      this.maxMs,
      MISSING_BACKOFF_INITIAL_MS * 2 ** Math.min(misses - 1, MISSING_BACKOFF_MAX_EXPONENT)
    )
    if (!prev && this.entries.size >= MAX_MISSING_BACKOFF_ENTRIES) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey)
      }
    }
    this.entries.set(targetPath, { misses, lastMissAt: now, retryAt: now + delayMs })
  }

  delete(targetPath: string): void {
    this.entries.delete(targetPath)
  }
}

export async function isPathMissingOnDisk(
  targetPath: string,
  scopeKey: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    await withBackgroundWorktreeFsSlot(() => stat(targetPath), {
      priority: BG,
      scopeKey,
      signal,
      boundStallReleases: true
    })
    return false
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return isDefinitiveAbsence(error)
  }
}

export function buildMissingGitCommonResult(
  query: Extract<WorktreeStatQuery, { type: 'git-common' }>,
  previous: GitCommonSnapshot | undefined,
  revision: number,
  didFullScan: boolean
): { snapshot: GitCommonSnapshot; result: WorktreeStatResult } {
  const snapshot: GitCommonSnapshot = {
    worktreesDirSignature: 'missing',
    worktreesDirIdentity: null,
    entries: new Map(),
    primarySignatures: new Map(),
    statusRefPaths: new Set(query.statusRefPaths),
    statusRefSignatures: new Map(),
    didFullScan
  }
  return {
    snapshot,
    result: {
      type: query.type,
      events: previous ? diffGitCommon(query.commonDirPath, previous, snapshot) : [],
      revision,
      reset: !previous && query.previous !== undefined,
      didFullScan,
      dirGateMissed: false,
      rootStatMissing: true,
      commonDirMissing: true,
      rootIdentity: null,
      pokeCursor: query.pokeCursor
    }
  }
}

export function buildMissingGitPrimaryResult(
  query: Extract<WorktreeStatQuery, { type: 'git-primary' }>,
  previous: PrimaryMetadataSnapshot | undefined,
  revision: number
): { snapshot: PrimaryMetadataSnapshot; result: WorktreeStatResult } {
  const snapshot: PrimaryMetadataSnapshot = {
    signatures: new Map(),
    statusRefPaths: new Set(query.statusRefPaths)
  }
  return {
    snapshot,
    result: {
      type: query.type,
      events: previous ? diffPrimaryMetadata(previous, snapshot) : [],
      revision,
      reset: !previous && query.previous !== undefined
    }
  }
}
