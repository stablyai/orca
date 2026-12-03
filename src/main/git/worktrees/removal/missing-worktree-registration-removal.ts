import { lstat, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  isMissingGitAdminEntry,
  readGitAdminFile
} from '../../../../shared/git/metadata/git-common-directory'
import {
  doesLinkedWorktreeAdminMatchPath,
  findLinkedWorktreeGitDirectory
} from '../../../../shared/git/worktrees/git-worktree-admin'
import { removeHostEmptyDirectory } from '../../../filesystem/host-tree-removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'

const NON_EMPTY_OR_BLOCKED_RMDIR_CODES = new Set([
  'ENOTEMPTY',
  'EEXIST',
  'EACCES',
  'EPERM',
  'EBUSY'
])

/** Malformed worktree registrations ending in `.git` must keep their repair/prune refusal. */
export function isGitFileWorktreePath(worktreePath: string): boolean {
  return worktreePath.split(/[\\/]/).at(-1) === '.git'
}

function buildWorktreeAdminOptions(repoPath: string, options: GitWorktreeExecOptions) {
  const wslRepo = parseWslPath(repoPath)
  const wslDistro = wslRepo?.distro ?? options.wslDistro
  return {
    wslRepo,
    adminOptions: {
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(wslDistro
        ? {
            translateGuestPath: (linuxPath: string) =>
              translateWslOutputPath(linuxPath, repoPath, options)
          }
        : {})
    }
  }
}

async function resolveLinkedWorktreeAdminDir(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
) {
  const { wslRepo, adminOptions } = buildWorktreeAdminOptions(repoPath, options)
  let adminDir = await findLinkedWorktreeGitDirectory(repoPath, worktreePath, adminOptions)
  // A direct cold-start call on a Windows-drive WSL repo may run before the distro's automount root is settled;
  // listing settles it via Git routing without importing a blocking helper here.
  if (!adminDir && !wslRepo && options.wslDistro && process.platform === 'win32') {
    const listed = await listWorktreesStrict(repoPath, options)
    if (!listed.some((row) => areWorktreePathsEqual(row.path, worktreePath))) {
      return { adminDir: null, adminOptions }
    }
    adminDir = await findLinkedWorktreeGitDirectory(repoPath, worktreePath, adminOptions)
  }
  return { adminDir, adminOptions }
}

async function assertWorktreeAdminUnlocked(adminDir: string, signal?: AbortSignal): Promise<void> {
  const lockedPath = join(adminDir, 'locked')
  try {
    await waitForPromiseWithSignal(lstat(lockedPath), signal)
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return
    }
    throw error
  }
  const reason = (await readGitAdminFile(lockedPath, signal).catch(() => null))?.trim()
  throw new Error(
    reason
      ? `cannot remove a locked working tree, lock reason: ${reason}`
      : 'cannot remove a locked working tree'
  )
}

export async function tryRemoveEmptyHostDirectory(
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return
  }
  let entry
  try {
    entry = await waitForPromiseWithSignal(lstat(worktreePath), options.signal)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return
    }
    throw error
  }
  // Never touch symlinks or non-directories; rmdir only removes an empty real directory.
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    return
  }
  try {
    await waitForPromiseWithSignal(removeHostEmptyDirectory(worktreePath), options.signal)
  } catch (error) {
    const code = getErrorCode(error)
    // Leave any non-empty or inaccessible folder untouched on disk; never recursively delete unverified files.
    if (code && NON_EMPTY_OR_BLOCKED_RMDIR_CODES.has(code)) {
      return
    }
    throw error
  }
}

/** Unregisters one missing worktree by removing only its admin directory, never touching files at worktreePath. */
export async function removeMissingWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const { adminDir, adminOptions } = await resolveLinkedWorktreeAdminDir(
    repoPath,
    worktreePath,
    options
  )
  if (adminDir) {
    await assertWorktreeAdminUnlocked(adminDir, options.signal)
    const access = getLocalWorktreePathAccess(options, worktreePath)
    if (!(await isWorktreePathMissing(worktreePath, access.statPath))) {
      throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    }
    // Recheck backlink and lock after the async path probe so concurrent `worktree repair` or `lock` survives.
    if (!(await doesLinkedWorktreeAdminMatchPath(adminDir, worktreePath, adminOptions))) {
      throw new Error(
        `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
      )
    }
    await assertWorktreeAdminUnlocked(adminDir, options.signal)
    await removeTree(adminDir, { signal: options.signal })
    await rmdir(dirname(adminDir)).catch(() => {})
    invalidateSparseCheckoutState(repoPath, worktreePath)
    bumpWorktreeScanGeneration(repoPath)
  }
  if (
    (await listWorktreesStrict(repoPath, options)).some((row) =>
      areWorktreePathsEqual(row.path, worktreePath)
    )
  ) {
    throw new Error(`Git still reports the worktree registration after cleanup: ${worktreePath}`)
  }
}

/**
 * Unregisters one dead worktree whose `.git` link is gone so `git worktree remove` cannot validate it.
 * Removes an empty directory via `rmdir`, leaves any non-empty/unverified folder untouched on disk,
 * and deletes only this worktree's admin directory (never pruning sibling registrations).
 * Returns false when the worktree is already unregistered or still has a `.git` entry.
 */
export async function removePrunableWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  if (isGitFileWorktreePath(worktreePath)) {
    return false
  }
  const { adminDir, adminOptions } = await resolveLinkedWorktreeAdminDir(
    repoPath,
    worktreePath,
    options
  )
  if (!adminDir) {
    return false
  }
  await assertWorktreeAdminUnlocked(adminDir, options.signal)
  const markerBefore = await waitForPromiseWithSignal(
    readCheckoutMarkerState(worktreePath, options),
    options.signal
  )
  if (markerBefore.kind !== 'absent') {
    return false
  }

  await tryRemoveEmptyHostDirectory(worktreePath, options)

  // Recheck marker, backlink, and lock right before deleting adminDir so a concurrent checkout, repair, or lock survives.
  const markerAfter = await waitForPromiseWithSignal(
    readCheckoutMarkerState(worktreePath, options),
    options.signal
  )
  if (markerAfter.kind !== 'absent') {
    throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
  }
  if (!(await doesLinkedWorktreeAdminMatchPath(adminDir, worktreePath, adminOptions))) {
    throw new Error(
      `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
    )
  }
  await assertWorktreeAdminUnlocked(adminDir, options.signal)
  await removeTree(adminDir, { signal: options.signal })
  await rmdir(dirname(adminDir)).catch(() => {})
  invalidateSparseCheckoutState(repoPath, worktreePath)
  bumpWorktreeScanGeneration(repoPath)

  if (
    (await listWorktreesStrict(repoPath, options)).some((row) =>
      areWorktreePathsEqual(row.path, worktreePath)
    )
  ) {
    throw new Error(`Git still reports the worktree registration after cleanup: ${worktreePath}`)
  }
  return true
}
