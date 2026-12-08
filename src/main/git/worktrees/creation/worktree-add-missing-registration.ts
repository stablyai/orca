import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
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
const FULL_COMMIT_OID_PATTERN = /^[0-9a-f]{40,}$/i

function matchesWorktreeAddStderr(error: unknown, pattern: RegExp): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return false
  }
  const stderr = readGitCommandFailureStderr(error)
  return stderr !== null && pattern.test(stderr)
}

async function resolveExistingAncestorRealpath(
  current: string,
  suffix: string[],
  fallback: string,
  realPath: (targetPath: string) => Promise<string>,
  pathLib: typeof posix | typeof win32,
  joinResolved: (resolvedAncestor: string, segments: string[]) => string
): Promise<string> {
  try {
    return joinResolved(await realPath(current), suffix)
  } catch (error) {
    const code = getErrorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return fallback
    }
    const parent = pathLib.dirname(current)
    if (parent === current) {
      return fallback
    }
    suffix.unshift(pathLib.basename(current))
    return resolveExistingAncestorRealpath(
      parent,
      suffix,
      fallback,
      realPath,
      pathLib,
      joinResolved
    )
  }
}

async function resolveMissingRegistrationTargetPath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  if (options.wslDistro || parseWslPath(worktreePath)) {
    const access = getLocalWorktreePathAccess(options, worktreePath)
    const pathLib =
      parseWslPath(worktreePath) || /^[A-Za-z]:[\\/]/.test(worktreePath) ? win32 : posix
    return resolveExistingAncestorRealpath(
      worktreePath,
      [],
      worktreePath,
      access.realPath,
      pathLib,
      (realGuest, segments) =>
        translateWslOutputPath(
          segments.length > 0 ? posix.join(realGuest, ...segments) : realGuest,
          repoPath,
          options
        )
    )
  }
  const pathLib = process.platform === 'win32' ? win32 : posix
  const absolute = pathLib.resolve(repoPath, worktreePath)
  return resolveExistingAncestorRealpath(absolute, [], absolute, realpath, pathLib, (real, parts) =>
    parts.length > 0 ? pathLib.join(real, ...parts) : real
  )
}

async function findRegisteredMissingWorktreePath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string | null> {
  const resolvedTarget = await resolveMissingRegistrationTargetPath(repoPath, worktreePath, options)
  const listed = await listWorktreesStrict(repoPath, options)
  const match = listed.find(
    (row) =>
      !row.isMainWorktree &&
      (areWorktreePathsEqual(row.path, resolvedTarget) ||
        areWorktreePathsEqual(row.path, worktreePath))
  )
  return match?.path ?? null
}

async function resolveExpectedBranchOid(
  repoPath: string,
  branchRef: string,
  effectiveBase: string | undefined,
  effectiveBaseOid: string | undefined,
  cleanupOptions: GitWorktreeExecOptions
): Promise<string | null> {
  if (effectiveBaseOid) {
    return effectiveBaseOid
  }
  const execOptions = gitExecOptions(repoPath, cleanupOptions)
  const expectedStart = effectiveBase ?? 'HEAD'
  try {
    const { stdout } = await gitExecFileAsync(
      ['log', '-g', '-n', '2', '--no-show-signature', '--format=%H%x09%gs', branchRef],
      execOptions
    )
    const entries = stdout
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
    if (entries.length === 1) {
      const [oid = '', subject = ''] = entries[0].split('\t')
      return FULL_COMMIT_OID_PATTERN.test(oid) &&
        subject === `branch: Created from ${expectedStart}`
        ? oid
        : null
    }
    if (entries.length > 1) {
      return null
    }
  } catch {}
  try {
    // Reflogs may be disabled (core.logAllRefUpdates=false); fall back to the requested start-point.
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `${expectedStart}^{commit}`],
      execOptions
    )
    return stdout.trim() || null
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
    branchRef,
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
    options
  } = args
  const shouldClearStrayBranch =
    !options.checkoutExistingBranch && addArgs.includes('-b') && branch.length > 0
  const clearStrayBranch = (): Promise<boolean> =>
    deleteStrayCreatedBranch(repoPath, branch, base?.effectiveBase, base?.effectiveBaseOid, options)
  const runGitWorktreeAdd = async (): Promise<void> => {
    await gitExecFileAsync([...(await checkoutWorkersArgs), ...addArgs], {
      ...gitExecOptions(repoPath, options),
      ...(!noCheckout ? { admissionClass: 'checkout' as const } : {}),
      // Resolve per call so later environment overrides take effect.
      timeout: resolveWorktreeAddTimeoutMs(),
      ...(args.onStderr ? { onStderr: args.onStderr } : {})
    })
  }
  try {
    await runGitWorktreeAdd()
  } catch (firstError) {
    if (options.signal?.aborted) {
      throw firstError
    }
    if (matchesWorktreeAddStderr(firstError, MISSING_LOCKED_WORKTREE_ADD_PATTERN)) {
      if (shouldClearStrayBranch) {
        await clearStrayBranch()
      }
      throw firstError
    }
    if (!matchesWorktreeAddStderr(firstError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN)) {
      throw firstError
    }
    // `git worktree add -b` creates the branch before checking for a stale registration.
    if (shouldClearStrayBranch && !(await clearStrayBranch())) {
      throw firstError
    }
    try {
      const registeredPath = await findRegisteredMissingWorktreePath(
        repoPath,
        worktreePath,
        options
      )
      if (!registeredPath) {
        throw firstError
      }
      await removeMissingWorktreeRegistration(repoPath, registeredPath, {
        ...options,
        force: false
      })
    } catch (cleanupError) {
      if (cleanupError === firstError) {
        throw firstError
      }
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
        (matchesWorktreeAddStderr(retryError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
          matchesWorktreeAddStderr(retryError, MISSING_LOCKED_WORKTREE_ADD_PATTERN))
      ) {
        await clearStrayBranch()
      }
      throw retryError
    }
  }
}
