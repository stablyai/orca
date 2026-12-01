import { lstat } from 'node:fs/promises'
import { platform } from 'node:process'
import type { BigIntStats, Dirent, Stats } from 'node:fs'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../shared/workspace-disk-space/workspace-space-types'
import { compactWorkspaceSpaceItems } from '../../../shared/workspace-disk-space/workspace-space-compaction'
import { escapeRegex } from '../../../shared/text/regex-escaping'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { scanWorkspaceSpaceEntryTree } from '../../../shared/workspace-disk-space/workspace-space-entry-traversal'
import type { WorkspaceSpaceEntryScan } from '../../../shared/workspace-disk-space/workspace-space-directory-frame'
import {
  collectWorkspaceSpaceDirectoryEntries,
  createWorkspaceSpaceScanBudget,
  WorkspaceSpaceScanCapacityError
} from '../../../shared/workspace-disk-space/workspace-space-scan-budget'
import {
  WorkspaceSpaceScanCancelledError,
  classifyWorkspaceSpaceError,
  throwIfWorkspaceSpaceScanAborted
} from './workspace-space-scan-control'
import {
  basenameWorkspaceFilesystemPath,
  createScannedWorkspaceSpaceRow,
  createUnavailableWorkspaceSpaceRow,
  joinWorkspaceFilesystemPath,
  toWorkspaceSpaceItem
} from './workspace-space-worktree-row'
import { openDirectory } from '../../../shared/open-directory'

const LOCAL_FS_CONCURRENCY = 48

function localSizeBytes(stats: Stats | BigIntStats): number {
  // POSIX stat reports allocated blocks in 512-byte units; Windows keeps its logical-size fallback.
  return platform === 'win32' ? Number(stats.size) : Number(stats.blocks) * 512
}

function normalizeDuPath(pathValue: string): string {
  const separator = platform === 'win32' ? '\\' : '/'
  const trimmed = pathValue.replace(new RegExp(`${escapeRegex(separator)}+$`), '')
  return trimmed.length > 0 ? trimmed : pathValue
}

function parseDuOutput(stdout: string): Map<string, number> {
  const sizes = new Map<string, number>()
  for (const line of stdout.split('\n')) {
    const normalizedLine = line.endsWith('\r') ? line.slice(0, -1) : line
    const match = /^(\d+)\s+(.+)$/.exec(normalizedLine)
    if (match) {
      sizes.set(normalizeDuPath(match[2]), Number(match[1]) * 1024)
    }
  }
  return sizes
}

async function scanLocalEntry(
  entryPath: string,
  name: string,
  signal?: AbortSignal
): Promise<WorkspaceSpaceEntryScan> {
  const seenHardLinks = new Set<string>()
  return scanWorkspaceSpaceEntryTree<Dirent>({
    rootPath: entryPath,
    rootName: name,
    concurrency: LOCAL_FS_CONCURRENCY,
    signal,
    entryName: (entry) => entry.name,
    joinPath: joinWorkspaceFilesystemPath,
    classifyEntry: async (path) => {
      const stats = platform === 'win32' ? await lstat(path) : await lstat(path, { bigint: true })
      throwIfWorkspaceSpaceScanAborted(signal)
      const kind = stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'directory' : 'file'
      if (platform !== 'win32' && kind !== 'directory' && stats.nlink > 1 && stats.ino !== 0n) {
        const identity = `${stats.dev}:${stats.ino}`
        if (seenHardLinks.has(identity)) {
          return { kind, sizeBytes: 0 }
        }
        seenHardLinks.add(identity)
      }
      return { kind, sizeBytes: localSizeBytes(stats) }
    },
    readDirectory: (path) => openDirectory(path),
    checkCancelled: () => throwIfWorkspaceSpaceScanAborted(signal),
    createCancellationError: () => new WorkspaceSpaceScanCancelledError(),
    isCancellationError: (error) => error instanceof WorkspaceSpaceScanCancelledError
  })
}

async function scanLocalTopLevelEntry(
  entryPath: string,
  name: string,
  duSizes: Map<string, number>,
  signal?: AbortSignal
): Promise<WorkspaceSpaceEntryScan | null> {
  throwIfWorkspaceSpaceScanAborted(signal)
  const stats = await lstat(entryPath)
  throwIfWorkspaceSpaceScanAborted(signal)
  const kind = stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'directory' : 'file'
  // du cannot identify these directory names or tell us which subtree got a top-level hard link's blocks.
  if (kind === 'directory' ? /[\r\n]/.test(name) : stats.nlink > 1) {
    return null
  }
  const sizeBytes =
    kind === 'directory' ? duSizes.get(normalizeDuPath(entryPath)) : localSizeBytes(stats)
  return sizeBytes === undefined
    ? null
    : { name, path: entryPath, kind, sizeBytes, skippedEntryCount: 0 }
}

async function scanLocalWorktreeWithDu(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  duSizes: Map<string, number>,
  signal?: AbortSignal
): Promise<WorkspaceSpaceWorktree> {
  throwIfWorkspaceSpaceScanAborted(signal)
  const rootStats = await lstat(worktree.path)
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    const root = await scanLocalEntry(
      worktree.path,
      basenameWorkspaceFilesystemPath(worktree.path),
      signal
    )
    const compact = compactWorkspaceSpaceItems((root.children ?? []).map(toWorkspaceSpaceItem))
    return createScannedWorkspaceSpaceRow(repo, worktree, scannedAt, {
      sizeBytes: root.sizeBytes,
      skippedEntryCount: root.skippedEntryCount,
      ...compact
    })
  }
  const directory = await openDirectory(worktree.path)
  const admission = await collectWorkspaceSpaceDirectoryEntries(
    directory,
    worktree.path,
    (entry) => entry.name,
    createWorkspaceSpaceScanBudget(),
    () => throwIfWorkspaceSpaceScanAborted(signal)
  )
  const entries = admission.entries
  throwIfWorkspaceSpaceScanAborted(signal)
  const rootSize = duSizes.get(normalizeDuPath(worktree.path))
  if (rootSize === undefined || /[\r\n]/.test(worktree.path)) {
    return scanLocalWorktreeWithNode(repo, worktree, scannedAt, signal)
  }
  const childStats = await mapWithConcurrency(entries, LOCAL_FS_CONCURRENCY, async (entry) => {
    try {
      return await scanLocalTopLevelEntry(
        joinWorkspaceFilesystemPath(worktree.path, entry.name),
        entry.name,
        duSizes,
        signal
      )
    } catch (error) {
      if (error instanceof WorkspaceSpaceScanCancelledError) {
        throw error
      }
      return null
    }
  })
  // An incomplete listing must not report only a directory inode as the subtree's size.
  if (!childStats.every((child) => child !== null)) {
    return scanLocalWorktreeWithNode(repo, worktree, scannedAt, signal)
  }
  return createScannedWorkspaceSpaceRow(repo, worktree, scannedAt, {
    sizeBytes: rootSize,
    skippedEntryCount: 0,
    ...compactWorkspaceSpaceItems(childStats.map(toWorkspaceSpaceItem))
  })
}

async function scanLocalWorktreeWithNode(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  signal?: AbortSignal
): Promise<WorkspaceSpaceWorktree> {
  try {
    const root = await scanLocalEntry(
      worktree.path,
      basenameWorkspaceFilesystemPath(worktree.path),
      signal
    )
    return createScannedWorkspaceSpaceRow(repo, worktree, scannedAt, {
      sizeBytes: root.sizeBytes,
      skippedEntryCount: root.skippedEntryCount,
      ...compactWorkspaceSpaceItems((root.children ?? []).map(toWorkspaceSpaceItem))
    })
  } catch (error) {
    if (error instanceof WorkspaceSpaceScanCancelledError) {
      throw error
    }
    const classified = classifyWorkspaceSpaceError(error)
    return createUnavailableWorkspaceSpaceRow(
      repo,
      worktree,
      scannedAt,
      classified.status,
      classified.message
    )
  }
}

export async function scanLocalWorkspaceSpaceWorktree(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  duOutput: string | null,
  signal?: AbortSignal
): Promise<WorkspaceSpaceWorktree> {
  throwIfWorkspaceSpaceScanAborted(signal)
  if (platform !== 'win32' && duOutput !== null) {
    try {
      return await scanLocalWorktreeWithDu(
        repo,
        worktree,
        scannedAt,
        parseDuOutput(duOutput),
        signal
      )
    } catch (error) {
      throwIfWorkspaceSpaceScanAborted(signal)
      if (error instanceof WorkspaceSpaceScanCancelledError) {
        throw error
      }
      if (error instanceof WorkspaceSpaceScanCapacityError) {
        const classified = classifyWorkspaceSpaceError(error)
        return createUnavailableWorkspaceSpaceRow(
          repo,
          worktree,
          scannedAt,
          classified.status,
          classified.message
        )
      }
    }
  }
  return scanLocalWorktreeWithNode(repo, worktree, scannedAt, signal)
}
