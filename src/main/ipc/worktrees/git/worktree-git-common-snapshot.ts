import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'
import {
  gitCommonDirectoryIdentity,
  type GitCommonSnapshot
} from './worktree-git-common-snapshot-diff'
import {
  gitCommonDirectorySignature,
  gitCommonFileSignature,
  snapshotGitCommonEntry,
  type GitCommonEntrySnapshot
} from './worktree-git-common-entry-snapshot'

// Share the global background FS semaphore so bulk polling cannot saturate Node's 4-thread libuv pool.
const GIT_COMMON_SNAPSHOT_CONCURRENCY = BACKGROUND_WORKTREE_FS_CONCURRENCY

// Bound per-poke in-place stat sweeps on giant repos: readdir still detects every add/remove,
// newly added entries are stat'd immediately, and existing entries rotate across pokes.
export const RECONCILIATION_POKE_SLICE = 256

export type RotatingPokeSlice = {
  limit: number
  cursor: number
  onNextCursor: (nextCursor: number) => void
}

async function snapshotStatusRefSignatures(
  paths: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>()
  for (const path of paths) {
    const signature = await gitCommonFileSignature(path, signal)
    if (signature !== null) {
      signatures.set(path, signature)
    }
  }
  return signatures
}

async function snapshotPrimaryCheckoutSignatures(
  commonDirPath: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const signatures = new Map<string, string>()
  for (const name of PRIMARY_CHECKOUT_METADATA_FILES) {
    const signature = await gitCommonFileSignature(join(commonDirPath, name), signal)
    if (signature !== null) {
      signatures.set(name, signature)
    }
  }
  return signatures
}

export async function snapshotGitCommon(
  commonDirPath: string,
  previous?: GitCommonSnapshot,
  includePrimary = true,
  forceFullScan = false,
  statusRefPaths = new Set<string>(),
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void,
  onRootMissing?: () => void,
  pokeSlice?: RotatingPokeSlice,
  signal?: AbortSignal
): Promise<GitCommonSnapshot> {
  const worktreesDir = join(commonDirPath, 'worktrees')
  const { worktreesDirSignature, primarySignatures, statusRefSignatures, entryPaths } =
    await withBackgroundWorktreeFsSlot(
      async () => {
        const worktreesDirSignature = await gitCommonDirectorySignature(
          worktreesDir,
          previous?.worktreesDirSignature,
          onRootMissing,
          signal
        )
        const primarySignatures = includePrimary
          ? await snapshotPrimaryCheckoutSignatures(commonDirPath, signal)
          : new Map<string, string>()
        const statusRefSignatures = await snapshotStatusRefSignatures(statusRefPaths, signal)
        // List every tick: coarse directory signatures can miss add/remove changes before the backstop.
        let entryPaths: string[]
        signal?.throwIfAborted()
        try {
          const entries = await readdir(worktreesDir, { withFileTypes: true })
          entryPaths = entries
            .filter((entry) => entry.isDirectory())
            .map((entry) => join(worktreesDir, entry.name))
        } catch (error) {
          entryPaths =
            (error as NodeJS.ErrnoException).code === 'ENOENT' || !previous
              ? []
              : [...previous.entries.keys()]
        }
        return { worktreesDirSignature, primarySignatures, statusRefSignatures, entryPaths }
      },
      { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background, scopeKey: commonDirPath, signal }
    )

  const entries = new Map<string, GitCommonEntrySnapshot>()
  let pathsToStat = entryPaths
  if (pokeSlice && previous && !forceFullScan && entryPaths.length > pokeSlice.limit) {
    const existing: string[] = []
    pathsToStat = []
    for (const entryPath of entryPaths) {
      if (previous.entries.has(entryPath)) {
        existing.push(entryPath)
      } else {
        pathsToStat.push(entryPath)
      }
    }
    if (existing.length > 0) {
      const count = Math.min(pokeSlice.limit, existing.length)
      const start = pokeSlice.cursor % existing.length
      const selected = new Set<string>()
      for (let i = 0; i < count; i += 1) {
        const entryPath = existing[(start + i) % existing.length]
        selected.add(entryPath)
        pathsToStat.push(entryPath)
      }
      pokeSlice.onNextCursor((start + count) % existing.length)
      for (const entryPath of existing) {
        if (!selected.has(entryPath)) {
          entries.set(entryPath, previous.entries.get(entryPath)!)
        }
      }
    }
  }
  await forEachWithConcurrency(pathsToStat, GIT_COMMON_SNAPSHOT_CONCURRENCY, async (entryPath) => {
    const previousEntry = previous?.entries.get(entryPath)
    entries.set(
      entryPath,
      await snapshotGitCommonEntry(
        entryPath,
        previousEntry,
        forceFullScan,
        statInPlaceLeaves,
        onDirGateMiss,
        signal
      )
    )
  })
  // Full-scan metrics count ungated metadata sweeps, not the cheap per-tick directory listing.
  return {
    worktreesDirSignature,
    worktreesDirIdentity: gitCommonDirectoryIdentity(worktreesDirSignature),
    entries,
    primarySignatures,
    statusRefPaths,
    statusRefSignatures,
    didFullScan: forceFullScan
  }
}
