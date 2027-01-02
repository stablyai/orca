import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { isShowRefNoMatchError } from '#shared/git/refs/git-show-ref-no-match'
import {
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '#shared/worktree/removal/removal'
import { errorMessage } from '#shared/errors/error-message'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { removeMissingWorktreeRegistration } from '../removal/missing-worktree-registration-removal'
import { removeWorktree } from '../removal/worktree-removal'
import {
  getErrorCode,
  gitExecOptions,
  normalizeLocalBranchRef,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { findRegisteredWorktreeAtPath } from './worktree-registered-at-path'

const MISSING_REGISTERED_WORKTREE_ADD_PATTERN =
  /fatal: .* is a missing but already registered worktree;/
const MISSING_LOCKED_WORKTREE_ADD_PATTERN = /fatal: .* is a missing but locked worktree;/
// Git validates start-point commits before invoking `git branch` (`builtin/worktree.c:962-996`).
const PRE_BRANCH_CREATION_ERROR_PATTERN =
  /fatal: (?:invalid reference:|not a valid object name:|'.*' is not a commit|ambiguous argument |'.*' matched multiple \(\d+\) remote tracking branches)/
const FULL_COMMIT_OID_PATTERN = /^[0-9a-f]{40,}$/i

function matchesWorktreeAddStderr(error: unknown, pattern: RegExp): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return false
  }
  const stderr = readGitCommandFailureStderr(error)
  return stderr !== null && pattern.test(stderr)
}

/** Drop signal/canStart/timeout so an abort cannot kill cleanup mid-way, e.g. a ref write mid-lock. */
function detachedCleanupOptions(options: GitWorktreeExecOptions): GitWorktreeExecOptions {
  return options.wslDistro ? { wslDistro: options.wslDistro } : {}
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
      [
        '-c',
        'log.date=default',
        'log',
        '-g',
        '-n',
        '2',
        '--no-show-signature',
        '--format=%H%x09%gs',
        branchRef
      ],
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
  } catch {
    // A failed reflog read cannot prove reflogs are disabled; fail closed and retain the branch.
    return null
  }
  // Never fall back to start-point OID without a single creation reflog entry: a pre-existing branch at the same commit could be checked out elsewhere.
  return null
}

async function deleteStrayCreatedBranch(
  repoPath: string,
  branch: string,
  effectiveBase: string | undefined,
  effectiveBaseOid: string | undefined,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const cleanupOptions = detachedCleanupOptions(options)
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

type WorktreeAddArgs = {
  repoPath: string
  worktreePath: string
  branch: string
  base?: { effectiveBase?: string; effectiveBaseOid?: string; startPoint?: string }
  addArgs: string[]
  checkoutWorkersArgs: Promise<string[]> | string[]
  noCheckout: boolean
  options: AddWorktreeOptions
  /** Let the add run as long as its checkout hooks need. */
  noTimeout?: boolean
  onStderr?: (stderrChunk: string) => void
}

/** What the cleanup after a failed add has to know about it. */
type FailedWorktreeAdd = {
  repoPath: string
  worktreePath: string
  branch: string
  createsNewBranch: boolean
  commandStartPoint: string | undefined
  options: AddWorktreeOptions
}

function describeWorktreeAdd(args: WorktreeAddArgs): FailedWorktreeAdd {
  const { repoPath, worktreePath, branch, base, addArgs, options } = args
  return {
    repoPath,
    worktreePath,
    branch,
    createsNewBranch:
      !options.checkoutExistingBranch && addArgs.includes('-b') && branch.length > 0,
    commandStartPoint:
      base?.startPoint ??
      (base?.effectiveBaseOid ? `${base.effectiveBaseOid}^{commit}` : base?.effectiveBase),
    options
  }
}

async function runGitWorktreeAdd(args: WorktreeAddArgs): Promise<void> {
  const { options } = args
  const workers = options.noCheckoutGitConfig ?? (await args.checkoutWorkersArgs)
  if (options.verifyCheckoutRoot) {
    await options.verifyCheckoutRoot()
  }
  await gitExecFileAsync([...workers, ...args.addArgs], {
    ...gitExecOptions(args.repoPath, options),
    ...(!args.noCheckout ? { admissionClass: 'checkout' as const } : {}),
    // Resolve per call so later environment overrides take effect.
    ...(args.noTimeout ? {} : { timeout: resolveWorktreeAddTimeoutMs() }),
    ...(args.onStderr ? { onStderr: args.onStderr } : {})
  })
}

// Always require the single literal creation reflog entry before deleting a branch so live history is never lost.
function clearStrayBranch(add: FailedWorktreeAdd): Promise<boolean> {
  return deleteStrayCreatedBranch(
    add.repoPath,
    add.branch,
    add.commandStartPoint,
    undefined,
    add.options
  )
}

async function hasStaleRegistrationAtTarget({
  repoPath,
  worktreePath,
  branch,
  options
}: FailedWorktreeAdd): Promise<boolean> {
  try {
    const registered = await findRegisteredWorktreeAtPath(
      repoPath,
      worktreePath,
      detachedCleanupOptions(options)
    )
    if (!registered) {
      return false
    }
    const { statPath } = getLocalWorktreePathAccess(options, worktreePath)
    if (await isWorktreePathMissing(worktreePath, statPath)) {
      return true
    }
    // An existing directory is only a stale registration when it belongs to another branch, never our live checkout.
    return !options.checkoutExistingBranch && normalizeLocalBranchRef(registered.branch) !== branch
  } catch (probeError) {
    console.warn(
      `addWorktree: failed to inspect worktree registration at ${worktreePath}`,
      probeError
    )
    return false
  }
}

/** Git cleaned its folder away but may have left the new branch; only then is there a branch to clear. */
function mayHaveLeftNewBranch(error: unknown): boolean {
  // Pre-branch start-point errors precede "Preparing worktree" and created nothing; never touch a concurrent branch.
  const stderr = readGitCommandFailureStderr(error) ?? ''
  if (!/^Preparing worktree /m.test(stderr) && PRE_BRANCH_CREATION_ERROR_PATTERN.test(stderr)) {
    return false
  }
  // Git junk-cleans a failed checkout (exit 128) but keeps the new branch.
  return getErrorCode(error) === '128'
}

/** Undo a `git worktree add` that failed halfway, e.g. a failing checkout filter or post-checkout hook. */
async function rollBackFailedAdd(add: FailedWorktreeAdd, error: unknown): Promise<void> {
  const { repoPath, worktreePath, branch, createsNewBranch, options } = add
  // A refused `git branch` step, e.g. the branch already exists, exits 255 and created nothing.
  // Without `-b`, Git refuses a taken path or branch with 128, so a checkout found there may be another create's.
  const refusedExitCode = createsNewBranch ? '255' : '128'
  if (
    (!createsNewBranch && !options.checkoutExistingBranch) ||
    options.signal?.aborted ||
    error instanceof GitCommandTimeoutError ||
    getErrorCode(error) === refusedExitCode
  ) {
    return
  }
  try {
    const { statPath } = getLocalWorktreePathAccess(options, worktreePath)
    if (await isWorktreePathMissing(worktreePath, statPath)) {
      if (mayHaveLeftNewBranch(error)) {
        await clearStrayBranch(add)
      }
      return
    }
    // A path the caller did not prove absent, even an empty folder Git checked out into, is not ours.
    if (!options.pathProvenAbsent) {
      return
    }
    const cleanupOptions = detachedCleanupOptions(options)
    const created = await findRegisteredWorktreeAtPath(repoPath, worktreePath, cleanupOptions)
    // Git refuses a branch that exists (`-b`) or is checked out (reuse), so a new checkout on it is the one this call made.
    if (!created || normalizeLocalBranchRef(created.branch) !== branch) {
      return
    }
    await removeWorktree(repoPath, created.path, true, {
      ...cleanupOptions,
      deleteBranch: false,
      knownRemovedWorktree: created
    })
    if (createsNewBranch) {
      // Require the single literal creation reflog entry so commits written by a failing hook are preserved.
      await clearStrayBranch(add)
    }
  } catch (cleanupError) {
    console.warn(`addWorktree: failed to roll back ${worktreePath} after failed add`, cleanupError)
  }
}

/** Which error the caller gets when the stale registration could not be removed. */
function errorForKeptRegistration(
  { worktreePath, options }: FailedWorktreeAdd,
  firstError: unknown,
  cleanupError: unknown
): unknown {
  if (cleanupError === firstError) {
    return firstError
  }
  const message = errorMessage(cleanupError)
  if (
    options.signal?.aborted ||
    isLockedWorktreeRemovalError(message) ||
    isSubmoduleWorktreeRemovalRefusal(message)
  ) {
    return cleanupError
  }
  console.warn(
    `addWorktree: failed to clear missing registration for ${worktreePath}`,
    cleanupError
  )
  return firstError
}

/** Run `git worktree add`: clear one stale missing registration and retry once, or roll back what a failed add left behind. */
export async function runWorktreeAddWithMissingRegistrationRecovery(
  args: WorktreeAddArgs
): Promise<void> {
  const { repoPath, worktreePath, options } = args
  const add = describeWorktreeAdd(args)
  try {
    await runGitWorktreeAdd(args)
  } catch (firstError) {
    if (options.signal?.aborted || options.noCheckoutGitConfig) {
      throw firstError
    }
    if (
      matchesWorktreeAddStderr(firstError, MISSING_LOCKED_WORKTREE_ADD_PATTERN) &&
      (await hasStaleRegistrationAtTarget(add))
    ) {
      if (add.createsNewBranch) {
        await clearStrayBranch(add)
      }
      throw firstError
    }
    if (
      !matchesWorktreeAddStderr(firstError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
      !(await hasStaleRegistrationAtTarget(add))
    ) {
      await rollBackFailedAdd(add, firstError)
      throw firstError
    }
    // `git worktree add -b` creates the branch before checking for a stale registration.
    if (add.createsNewBranch && !(await clearStrayBranch(add))) {
      throw firstError
    }
    // Stays here: a helper of its own would put a wait between clearing the way and the retry.
    try {
      const registered = await findRegisteredWorktreeAtPath(repoPath, worktreePath, options)
      if (!registered) {
        throw firstError
      }
      await removeMissingWorktreeRegistration(repoPath, registered.path, {
        ...options,
        force: false
      })
    } catch (cleanupError) {
      throw errorForKeptRegistration(add, firstError, cleanupError)
    }
    try {
      await runGitWorktreeAdd(args)
    } catch (retryError) {
      const isTargetMissingRegistration =
        (matchesWorktreeAddStderr(retryError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
          matchesWorktreeAddStderr(retryError, MISSING_LOCKED_WORKTREE_ADD_PATTERN)) &&
        (await hasStaleRegistrationAtTarget(add))
      if (!isTargetMissingRegistration) {
        await rollBackFailedAdd(add, retryError)
      } else if (add.createsNewBranch && !options.signal?.aborted) {
        await clearStrayBranch(add)
      }
      throw retryError
    }
  }
}
