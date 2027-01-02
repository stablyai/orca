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
import {
  getErrorCode,
  gitExecOptions,
  normalizeLocalBranchRef,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import { runGitKeepingFailedHook } from './checkout-hook-failure'
import { findRegisteredWorktreeAtPath } from './worktree-registered-at-path'

const MISSING_REGISTERED_WORKTREE_ADD_PATTERN =
  /fatal: .* is a missing but already registered worktree;/
const MISSING_LOCKED_WORKTREE_ADD_PATTERN = /fatal: .* is a missing but locked worktree;/
// Git validates start-point commits before invoking `git branch` (`builtin/worktree.c:962-996`).
const PRE_BRANCH_CREATION_ERROR_PATTERN =
  /fatal: (?:invalid reference:|not a valid object name:|'.*' is not a commit|ambiguous argument |'.*' matched multiple \(\d+\) remote tracking branches)/
// Git prints this to stdout after writing the files and before the hook, whose own output goes to stderr.
const CHECKOUT_WRITTEN_PATTERN = /^HEAD is now at /m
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

/** Run `git worktree add`: clear one stale missing registration and retry once. Resolves to a warning when only the checkout hook failed. */
export async function runWorktreeAddWithMissingRegistrationRecovery(args: {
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
}): Promise<string | undefined> {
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
  const createsNewBranch =
    !options.checkoutExistingBranch && addArgs.includes('-b') && branch.length > 0
  const commandStartPoint =
    base?.startPoint ??
    (base?.effectiveBaseOid ? `${base.effectiveBaseOid}^{commit}` : base?.effectiveBase)
  // Always require the single literal creation reflog entry before deleting a branch so live history is never lost.
  const clearStrayBranch = (): Promise<boolean> =>
    deleteStrayCreatedBranch(repoPath, branch, commandStartPoint, undefined, options)
  const hasStaleRegistrationAtTarget = async (): Promise<boolean> => {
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
      return (
        !options.checkoutExistingBranch && normalizeLocalBranchRef(registered.branch) !== branch
      )
    } catch (probeError) {
      console.warn(
        `addWorktree: failed to inspect worktree registration at ${worktreePath}`,
        probeError
      )
      return false
    }
  }
  const isTargetMissing = (): Promise<boolean> =>
    isWorktreePathMissing(worktreePath, getLocalWorktreePathAccess(options, worktreePath).statPath)
  /** Whether this add wrote its files. Exit codes cannot tell: a hook can end with any of Git's own. */
  const isCheckedOut = async (error: unknown): Promise<boolean> => {
    const timedOut = error instanceof GitCommandTimeoutError
    const wroteFiles = CHECKOUT_WRITTEN_PATTERN.test(String(Object(error).stdout))
    if (noCheckout || (!wroteFiles && !(timedOut && options.pathProvenAbsent))) {
      return false
    }
    try {
      const created = await findRegisteredWorktreeAtPath(
        repoPath,
        worktreePath,
        detachedCleanupOptions(options)
      )
      if (!created || (await isTargetMissing())) {
        return false
      }
      // A timeout on Windows returns no output, but Git keeps the folder locked until its files are written.
      return (
        wroteFiles ||
        (!created.locked &&
          normalizeLocalBranchRef(created.branch).normalize('NFC') === branch.normalize('NFC'))
      )
    } catch (inspectError) {
      console.warn(`addWorktree: could not inspect ${worktreePath} after failed add`, inspectError)
      return false
    }
  }
  /** Git clears the folder of a failed checkout but keeps the branch it created. */
  const clearBranchOfFailedAdd = async (error: unknown): Promise<void> => {
    if (
      !createsNewBranch ||
      options.signal?.aborted ||
      error instanceof GitCommandTimeoutError ||
      // A refused `git branch` step, e.g. the branch already exists, exits 255 and created nothing.
      getErrorCode(error) !== '128'
    ) {
      return
    }
    try {
      if (await isTargetMissing()) {
        // Pre-branch start-point errors precede "Preparing worktree" and created nothing; never touch a concurrent branch.
        const stderr = readGitCommandFailureStderr(error) ?? ''
        if (
          !/^Preparing worktree /m.test(stderr) &&
          PRE_BRANCH_CREATION_ERROR_PATTERN.test(stderr)
        ) {
          return
        }
        // No OID shortcut: the branch must also have the single "Created from <start>" reflog entry.
        await deleteStrayCreatedBranch(repoPath, branch, commandStartPoint, undefined, options)
      }
    } catch (cleanupError) {
      console.warn(
        `addWorktree: failed to roll back ${worktreePath} after failed add`,
        cleanupError
      )
    }
  }
  const runGitWorktreeAdd = async (): Promise<string | undefined> => {
    const workers = options.noCheckoutGitConfig ?? (await checkoutWorkersArgs)
    if (options.verifyCheckoutRoot) {
      await options.verifyCheckoutRoot()
    }
    // Git before 2.36 drops the line `isCheckedOut` reads when reset.quiet is set.
    const config = noCheckout ? workers : [...workers, '-c', 'reset.quiet=false']
    return runGitKeepingFailedHook(isCheckedOut, [...config, ...addArgs], {
      ...gitExecOptions(repoPath, options),
      ...(!noCheckout ? { admissionClass: 'checkout' as const } : {}),
      // Resolve per call so later environment overrides take effect.
      ...(args.noTimeout ? {} : { timeout: resolveWorktreeAddTimeoutMs() }),
      ...(args.onStderr ? { onStderr: args.onStderr } : {})
    })
  }
  try {
    return await runGitWorktreeAdd()
  } catch (firstError) {
    if (options.signal?.aborted || options.noCheckoutGitConfig) {
      throw firstError
    }
    if (
      matchesWorktreeAddStderr(firstError, MISSING_LOCKED_WORKTREE_ADD_PATTERN) &&
      (await hasStaleRegistrationAtTarget())
    ) {
      if (createsNewBranch) {
        await clearStrayBranch()
      }
      throw firstError
    }
    if (
      !matchesWorktreeAddStderr(firstError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
      !(await hasStaleRegistrationAtTarget())
    ) {
      await clearBranchOfFailedAdd(firstError)
      throw firstError
    }
    // `git worktree add -b` creates the branch before checking for a stale registration.
    if (createsNewBranch && !(await clearStrayBranch())) {
      throw firstError
    }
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
      if (cleanupError === firstError) {
        throw firstError
      }
      const message = errorMessage(cleanupError)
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
      return await runGitWorktreeAdd()
    } catch (retryError) {
      const isTargetMissingRegistration =
        (matchesWorktreeAddStderr(retryError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
          matchesWorktreeAddStderr(retryError, MISSING_LOCKED_WORKTREE_ADD_PATTERN)) &&
        (await hasStaleRegistrationAtTarget())
      if (!isTargetMissingRegistration) {
        await clearBranchOfFailedAdd(retryError)
      } else if (createsNewBranch && !options.signal?.aborted) {
        await clearStrayBranch()
      }
      throw retryError
    }
  }
}
