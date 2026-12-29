import { lstat, mkdtemp, rename, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { readGitAdminFile } from '../../../../shared/git/metadata/git-common-directory'
import {
  doesLinkedWorktreeAdminMatchPath,
  findLinkedWorktreeGitDirectory
} from '../../../../shared/git/worktrees/git-worktree-admin'
import { isIncompleteChildOutput } from '../../../../shared/process-streams/bounded-child-output-drain'
import { SUBMODULE_REMOVAL_REFUSAL } from '../../../../shared/worktree/removal/removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { readWorktreeAdminHead } from '../catalog/worktree-list-reader'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import { preserveDetachedHeadAfterWorktreeRemoval } from './detached-worktree-head-preservation'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

export function buildWorktreeAdminOptions(repoPath: string, options: GitWorktreeExecOptions) {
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

export async function resolveLinkedWorktreeAdminDir(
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

export async function assertWorktreeAdminUnlocked(
  adminDir: string,
  signal?: AbortSignal
): Promise<void> {
  const lockedPath = join(adminDir, 'locked')
  try {
    await waitForPromiseWithSignal(lstat(lockedPath), signal)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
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

export async function assertWorktreeAdminHasNoSubmodules(
  adminDir: string,
  force: boolean,
  signal?: AbortSignal
): Promise<void> {
  if (force) {
    return
  }
  try {
    await waitForPromiseWithSignal(lstat(join(adminDir, 'modules')), signal)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return
    }
    throw error
  }
  throw new Error(SUBMODULE_REMOVAL_REFUSAL)
}

/** Atomically move `adminDir` out of `<commonDir>/worktrees/` before recursive disposal, rolling back if a lock/repair/submodule raced in. */
export async function stageAndDisposeLinkedWorktreeAdminDir(args: {
  repoPath: string
  worktreePath: string
  adminDir: string
  adminOptions: ReturnType<typeof buildWorktreeAdminOptions>['adminOptions']
  options: GitWorktreeExecOptions
  force: boolean
  verifyBeforeStage: () => Promise<void>
  verifyAfterStage?: () => Promise<void>
  beforeDisposeStaged?: (stagedDir: string) => Promise<void>
}): Promise<void> {
  const {
    repoPath,
    worktreePath,
    adminDir,
    adminOptions,
    options,
    force,
    verifyBeforeStage,
    verifyAfterStage,
    beforeDisposeStaged
  } = args
  await verifyBeforeStage()
  if (!(await doesLinkedWorktreeAdminMatchPath(adminDir, worktreePath, adminOptions))) {
    throw new Error(
      `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
    )
  }
  await assertWorktreeAdminUnlocked(adminDir, options.signal)
  await assertWorktreeAdminHasNoSubmodules(adminDir, force, options.signal)
  throwIfSignalAborted(options.signal)

  const worktreesAdminParent = dirname(adminDir)
  // Keep the same depth outside worktrees/ so Git can resolve the staged entry's relative commondir.
  const stagingRoot = await mkdtemp(join(dirname(worktreesAdminParent), '.orca-pruning-worktree-'))
  const stagedDir = join(stagingRoot, 'admin')
  try {
    throwIfSignalAborted(options.signal)
    await rename(adminDir, stagedDir)
  } catch (error) {
    await rmdir(stagingRoot).catch(() => {})
    if (isDefinitiveAbsence(error)) {
      return
    }
    throw error
  }
  try {
    await verifyAfterStage?.()
    if (
      !(await doesLinkedWorktreeAdminMatchPath(stagedDir, worktreePath, adminOptions, adminDir))
    ) {
      throw new Error(
        `Worktree registration changed during deletion: ${worktreePath}. Retry deletion.`
      )
    }
    await assertWorktreeAdminUnlocked(stagedDir, options.signal)
    await assertWorktreeAdminHasNoSubmodules(stagedDir, force, options.signal)
    if (beforeDisposeStaged) {
      await beforeDisposeStaged(stagedDir)
      await verifyAfterStage?.()
    }
  } catch (error) {
    // A concurrent checkout, repair, lock, or submodule appeared: put the admin entry back untouched.
    await rename(stagedDir, adminDir).catch(() => {})
    await rmdir(stagingRoot).catch(() => {})
    throw error
  }
  await removeTree(stagingRoot, { signal: options.signal })
  await rmdir(worktreesAdminParent).catch(() => {})
  invalidateSparseCheckoutState(repoPath, worktreePath)
  bumpWorktreeScanGeneration(repoPath)
}

export async function verifyRegistrationRemovedFromGit(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  if (
    (await listWorktreesStrict(repoPath, options)).some((row) =>
      areWorktreePathsEqual(row.path, worktreePath)
    )
  ) {
    throw new Error(`Git still reports the worktree registration after cleanup: ${worktreePath}`)
  }
}

export async function preserveStagedWorktreeDetachedHead(
  stagedDir: string | null,
  repoPath: string,
  worktreePath: string,
  fallback: { branch: string; head: string },
  options: GitWorktreeExecOptions
): Promise<RemoveWorktreeResult | undefined> {
  const raw = stagedDir ? await readWorktreeAdminHead(stagedDir, options) : null
  const head =
    raw && !raw.startsWith('ref:') ? raw : !raw && !fallback.branch ? fallback.head.trim() : null
  if (!head || !isFullGitObjectId(head) || /^0+$/.test(head)) {
    return undefined
  }
  const preserved = await preserveDetachedHeadAfterWorktreeRemoval(
    repoPath,
    worktreePath,
    { head },
    options
  )
  if (preserved.unsavedDetachedHead) {
    throw new Error(
      preserved.warning ?? `Failed to preserve detached HEAD ${head} before unregistering.`
    )
  }
  return preserved
}

export class MissingCheckoutReappearedError extends Error {
  constructor(worktreePath: string) {
    super(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    this.name = 'MissingCheckoutReappearedError'
  }
}

/** Decide whether a removed Windows checkout still has a registration row to purge. */
export async function needsWindowsWorktreeRegistrationRemoval(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  try {
    return (await listWorktreesStrict(repoPath, options)).some((row) =>
      areWorktreePathsEqual(row.path, worktreePath)
    )
  } catch (error) {
    if (
      !isIncompleteChildOutput(error) ||
      options.signal?.aborted ||
      !(await isWorktreePathMissing(worktreePath))
    ) {
      throw error
    }
    // Prefer the admin-directory witness when a withheld EOF blocks listing after disk removal.
    const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
    try {
      return (await findLinkedWorktreeGitDirectory(repoPath, worktreePath, adminOptions)) !== null
    } catch {
      throw error
    }
  }
}

/** Unregisters one missing worktree by removing only its admin directory, never touching files at worktreePath. */
export async function removeMissingWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions & {
    force?: boolean
    beforeDisposeStaged?: (stagedDir: string) => Promise<void>
  } = {}
): Promise<void> {
  const { adminDir, adminOptions } = await resolveLinkedWorktreeAdminDir(
    repoPath,
    worktreePath,
    options
  )
  if (adminDir) {
    await assertWorktreeAdminUnlocked(adminDir, options.signal)
    const access = getLocalWorktreePathAccess(options, worktreePath)
    const assertPathStillMissing = async (): Promise<void> => {
      if (!(await isWorktreePathMissing(worktreePath, access.statPath))) {
        throw new MissingCheckoutReappearedError(worktreePath)
      }
    }
    await stageAndDisposeLinkedWorktreeAdminDir({
      repoPath,
      worktreePath,
      adminDir,
      adminOptions,
      options,
      force: options.force === true,
      verifyBeforeStage: assertPathStillMissing,
      verifyAfterStage: assertPathStillMissing,
      beforeDisposeStaged: options.beforeDisposeStaged
    })
  }
  try {
    await verifyRegistrationRemovedFromGit(repoPath, worktreePath, options)
  } catch (error) {
    // The admin directory was just disposed, so a withheld EOF cannot mean the row survived.
    if (!adminDir || !isIncompleteChildOutput(error) || options.signal?.aborted) {
      throw error
    }
  }
}
