import { constants, type Dirent } from 'node:fs'
import { access, lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import {
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  getErrorCode,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

const WALK_CONCURRENCY = 16
const ENTRY_REMOVAL_ACCESS = constants.W_OK | constants.X_OK
const STICKY_BIT = 0o1000

type RemovalBlocker =
  | { kind: 'inaccessible'; directory: string }
  | { kind: 'unwritable'; directory: string }
  | { kind: 'sticky-owner'; directory: string; entry: string }

type DirectoryInspection = { blocker: RemovalBlocker } | { directories: string[] } | null

export class WorktreeDirectoryPermissionError extends Error {
  constructor(
    readonly directory: string,
    message: string
  ) {
    super(message)
    this.name = 'WorktreeDirectoryPermissionError'
  }
}

/** Refuse a local POSIX removal before Git mutates the checkout when a directory cannot lose its entries. */
export async function assertWorktreeDirectoriesRemovable(
  worktreePath: string,
  options: Pick<GitWorktreeExecOptions, 'wslDistro' | 'signal'> = {}
): Promise<void> {
  if (process.platform === 'win32' || options.wslDistro || parseWslPath(worktreePath)) {
    return
  }
  const timeout = AbortSignal.timeout(WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const blocker = await waitForPromiseWithSignal(
    findRemovalBlocker(worktreePath, signal),
    signal
  ).catch(() => null)
  if (!blocker) {
    return
  }
  throw new WorktreeDirectoryPermissionError(blocker.directory, describeBlocker(blocker))
}

async function findRemovalBlocker(
  worktreePath: string,
  signal: AbortSignal
): Promise<RemovalBlocker | null> {
  let level = [worktreePath]
  while (level.length > 0 && !signal.aborted) {
    const inspections = await mapWithConcurrency(level, WALK_CONCURRENCY, (directory) =>
      inspectDirectory(directory)
    )
    if (signal.aborted) {
      return null
    }
    const next: string[] = []
    for (const inspection of inspections) {
      if (!inspection) {
        continue
      }
      if ('blocker' in inspection) {
        return inspection.blocker
      }
      next.push(...inspection.directories)
    }
    level = next
  }
  return null
}

async function inspectDirectory(directory: string): Promise<DirectoryInspection> {
  try {
    const info = await lstat(directory)
    // Removal unlinks a symlink itself; never inspect what it points at.
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return null
    }
    const entries = await readdir(directory, { withFileTypes: true })
    if (entries.length === 0) {
      return { directories: [] }
    }
    if (!(await canRemoveEntries(directory))) {
      return { blocker: { kind: 'unwritable', directory } }
    }
    if ((info.mode & STICKY_BIT) !== 0) {
      const stickyBlocker = await inspectStickyEntries(directory, entries)
      if (stickyBlocker) {
        return { blocker: stickyBlocker }
      }
    }
    return {
      directories: entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => join(directory, entry.name))
    }
  } catch (error) {
    return isPermissionFailure(error) ? { blocker: { kind: 'inaccessible', directory } } : null
  }
}

async function canRemoveEntries(directory: string): Promise<boolean> {
  try {
    await access(directory, ENTRY_REMOVAL_ACCESS)
    return true
  } catch (error) {
    if (isPermissionFailure(error)) {
      return false
    }
    throw error
  }
}

async function inspectStickyEntries(
  directory: string,
  entries: readonly Dirent[]
): Promise<RemovalBlocker | null> {
  const euid = process.geteuid?.()
  if (euid === undefined) {
    return null
  }
  for (const entry of entries) {
    const entryPath = join(directory, entry.name)
    let info
    try {
      info = await lstat(entryPath)
    } catch (error) {
      if (isPermissionFailure(error)) {
        return { kind: 'inaccessible', directory }
      }
      continue
    }
    if (info.uid !== euid) {
      return { kind: 'sticky-owner', directory, entry: entryPath }
    }
  }
  return null
}

function isPermissionFailure(error: unknown): boolean {
  const code = getErrorCode(error)
  return code === 'EACCES' || code === 'EPERM'
}

function describeBlocker(blocker: RemovalBlocker): string {
  if (blocker.kind === 'sticky-owner') {
    return `Cannot remove the worktree: ${blocker.entry} is owned by another user inside the sticky directory ${blocker.directory}, so its entries cannot be removed. Fix the directory permissions or ownership, then retry deletion. The worktree was left unchanged.`
  }
  if (blocker.kind === 'inaccessible') {
    return `Cannot remove the worktree: the directory ${blocker.directory} cannot be read by the current user, so its entries cannot be removed. Fix the directory permissions or ownership, then retry deletion. The worktree was left unchanged.`
  }
  return `Cannot remove the worktree: the directory ${blocker.directory} is not writable by the current user, so its entries cannot be removed. Fix the directory permissions or ownership, then retry deletion. The worktree was left unchanged.`
}
