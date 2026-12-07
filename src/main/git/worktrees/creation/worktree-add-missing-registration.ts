import { realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { removeMissingWorktreeRegistration } from '../removal/missing-worktree-registration-removal'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

const MISSING_REGISTERED_WORKTREE_ADD_PATTERN =
  /fatal: .* is a missing but already registered worktree;/
const MISSING_LOCKED_WORKTREE_ADD_PATTERN = /fatal: .* is a missing but locked worktree;/

function isMissingRegisteredWorktreeAddError(error: unknown): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return false
  }
  const stderr = readGitCommandFailureStderr(error)
  return stderr !== null && MISSING_REGISTERED_WORKTREE_ADD_PATTERN.test(stderr)
}

function isMissingLockedWorktreeAddError(error: unknown): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return false
  }
  const stderr = readGitCommandFailureStderr(error)
  return stderr !== null && MISSING_LOCKED_WORKTREE_ADD_PATTERN.test(stderr)
}

async function resolveExistingAncestorRealpath(
  current: string,
  suffix: string[],
  fallback: string
): Promise<string> {
  try {
    const real = await realpath(current)
    return suffix.length > 0 ? join(real, ...suffix) : real
  } catch (error) {
    const code = getErrorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return fallback
    }
    const parent = dirname(current)
    if (parent === current) {
      return fallback
    }
    suffix.unshift(basename(current))
    return resolveExistingAncestorRealpath(parent, suffix, fallback)
  }
}

async function resolveMissingRegistrationTargetPath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return worktreePath
  }
  const absolute = resolve(repoPath, worktreePath)
  return resolveExistingAncestorRealpath(absolute, [], absolute)
}

async function resolveExpectedBranchOid(
  repoPath: string,
  effectiveBase: string | undefined,
  effectiveBaseOid: string | undefined,
  cleanupOptions: GitWorktreeExecOptions
): Promise<string | null> {
  if (effectiveBaseOid) {
    return effectiveBaseOid
  }
  const baseRef = effectiveBase ? `${effectiveBase}^{commit}` : 'HEAD^{commit}'
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', baseRef],
      gitExecOptions(repoPath, cleanupOptions)
    )
    const oid = stdout.trim()
    return oid.length > 0 ? oid : null
  } catch {
    return null
  }
}

async function deleteStrayCreatedBranch(
  repoPath: string,
  branch: string,
  effectiveBase: string | undefined,
  effectiveBaseOid: string | undefined,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  // Drop signal/canStart/timeout so an abort cannot kill a ref write mid-lock.
  const cleanupOptions: GitWorktreeExecOptions = options.wslDistro
    ? { wslDistro: options.wslDistro }
    : {}
  const execOptions = gitExecOptions(repoPath, cleanupOptions)
  const branchRef = `refs/heads/${branch}`
  try {
    await gitExecFileAsync(['show-ref', '--verify', '--quiet', '--', branchRef], execOptions)
  } catch (error) {
    // Future Git versions that validate the path before creating the branch leave nothing to delete.
    if (isShowRefNoMatchError(error)) {
      return true
    }
    console.warn(`addWorktree: failed to inspect stray branch "${branch}" after failed add`, error)
    return false
  }
  const baseOid = await resolveExpectedBranchOid(
    repoPath,
    effectiveBase,
    effectiveBaseOid,
    cleanupOptions
  )
  if (!baseOid) {
    console.warn(
      `addWorktree: could not resolve base OID to safely delete stray branch "${branch}"`
    )
    return false
  }
  try {
    // Compare-and-delete ensures a pre-existing branch with unique commits is never removed.
    await gitExecFileAsync(['update-ref', '-d', branchRef, baseOid], execOptions)
    return true
  } catch (error) {
    console.warn(`addWorktree: failed to delete stray branch "${branch}" after failed add`, error)
    return false
  }
}

/** Clear one stale missing unlocked registration after `git worktree add` fails on it, then retry once. */
export async function runWorktreeAddWithMissingRegistrationRecovery(args: {
  repoPath: string
  worktreePath: string
  branch: string
  base?: { effectiveBase?: string; effectiveBaseOid?: string }
  addArgs: string[]
  checkoutWorkersArgs: Promise<string[]> | string[]
  noCheckout: boolean
  options: AddWorktreeOptions
  onStderr?: (stderrChunk: string) => void
}): Promise<void> {
  const {
    repoPath,
    worktreePath,
    branch,
    base,
    addArgs,
    checkoutWorkersArgs,
    noCheckout,
    options,
    onStderr
  } = args
  const effectiveBase = base?.effectiveBase
  const effectiveBaseOid = base?.effectiveBaseOid
  const shouldClearStrayBranch =
    !options.checkoutExistingBranch && addArgs.includes('-b') && branch.length > 0
  const runGitWorktreeAdd = async (): Promise<void> => {
    await gitExecFileAsync([...(await checkoutWorkersArgs), ...addArgs], {
      ...gitExecOptions(repoPath, options),
      ...(!noCheckout ? { admissionClass: 'checkout' as const } : {}),
      // Resolve per call so later environment overrides take effect.
      timeout: resolveWorktreeAddTimeoutMs(),
      ...(onStderr ? { onStderr } : {})
    })
  }
  try {
    await runGitWorktreeAdd()
  } catch (firstError) {
    if (options.signal?.aborted) {
      throw firstError
    }
    if (isMissingLockedWorktreeAddError(firstError)) {
      if (shouldClearStrayBranch) {
        await deleteStrayCreatedBranch(repoPath, branch, effectiveBase, effectiveBaseOid, options)
      }
      throw firstError
    }
    if (!isMissingRegisteredWorktreeAddError(firstError)) {
      throw firstError
    }
    // `git worktree add -b` creates the branch before checking for a stale registration.
    const branchCleared = shouldClearStrayBranch
      ? await deleteStrayCreatedBranch(repoPath, branch, effectiveBase, effectiveBaseOid, options)
      : true
    if (!branchCleared) {
      throw firstError
    }
    try {
      const targetPath = await resolveMissingRegistrationTargetPath(repoPath, worktreePath, options)
      await removeMissingWorktreeRegistration(repoPath, targetPath, { ...options, force: false })
    } catch (cleanupError) {
      const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      if (
        options.signal?.aborted ||
        isLockedWorktreeRemovalError(message) ||
        isSubmoduleWorktreeRemovalRefusal(message)
      ) {
        throw cleanupError
      }
      console.warn(
        `addWorktree: failed to clear missing registration for ${worktreePath}`,
        cleanupError
      )
      throw firstError
    }
    try {
      await runGitWorktreeAdd()
    } catch (retryError) {
      if (
        shouldClearStrayBranch &&
        !options.signal?.aborted &&
        (isMissingRegisteredWorktreeAddError(retryError) ||
          isMissingLockedWorktreeAddError(retryError))
      ) {
        await deleteStrayCreatedBranch(repoPath, branch, effectiveBase, effectiveBaseOid, options)
      }
      throw retryError
    }
  }
}
