import { errorMessage } from '#shared/errors/error-message'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from '../../refs/resolution/local-branch-merge-proof'
import { isAnyBranchReservedByWorktreeOperation } from '../../../../shared/git/worktrees/git-worktree-admin'
import { probeBranchUsageFromWorktreeAdmin } from '../../../../shared/git/worktrees/git-worktree-branch-usage'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import { isBranchCheckedOutInWorktreeError } from '../../../../shared/git/branches/git-branch-delete-refusal'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import { distroWorktreeWorkMayStart } from '../catalog/worktree-list-from-records'
import { buildWorktreeAdminOptions } from './missing-worktree-registration-removal'
import {
  branchMovedMessage,
  checkedOutMessage,
  DEFAULT_BRANCH_UNVERIFIED_MESSAGE,
  PROTECTED_BRANCH_MESSAGE,
  INVALID_BRANCH_NAME_MESSAGE,
  missingSavedCommitMessage
} from '../../../../shared/git/branches/preserved-branch-force-delete-refusal'

import {
  type GitWorktreeExecOptions,
  type RemoveWorktreeOptions,
  gitExecOptions,
  normalizeLocalBranchRef
} from '../worktree-operation-options'
import {
  defaultBranchProtection,
  isAlwaysProtectedBranch,
  retainedDefaultBranch,
  verifiedMergedBranchMatches
} from './verified-merged-branch-guard'

class BranchCheckedOutError extends Error {
  constructor(branchName: string) {
    super(checkedOutMessage(branchName))
    this.name = 'BranchCheckedOutError'
  }
}

class BranchMovedError extends Error {}

// The original ref was deleted. A cleanup request for it must never apply to a replacement.
export class BranchRecoveryError extends Error {
  constructor(
    message: string,
    cause: unknown,
    readonly restoredHead?: string
  ) {
    super(message, { cause })
  }
}

export async function localBranchExists(
  repoPath: string,
  branchName: string,
  options: RemoveWorktreeOptions = {}
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['show-ref', '--verify', '--quiet', '--', `refs/heads/${branchName}`],
      gitExecOptions(repoPath, options)
    )
    return true
  } catch (error) {
    // Only show-ref exit 1 proves absence; other errors must fail removal, not skip branch cleanup.
    if (!isShowRefNoMatchError(error)) {
      throw error
    }
    return false
  }
}

async function branchRecoveryResult(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  failure: BranchRecoveryError,
  options: GitWorktreeExecOptions
): Promise<RemoveWorktreeResult> {
  const live = await readLiveLocalBranchHead(repoPath, branchName, options)
  if (live && live === failure.restoredHead) {
    return {
      branchDeleted: false,
      branchDeleteOutcome:
        failure.cause instanceof BranchCheckedOutError ? 'checked-out' : 'preserved',
      warning: `Git restored the tip of "${branchName}" after deletion. Its earlier reflog may be gone.`
    }
  }
  const warning = `Orca couldn't confirm the restoration of "${branchName}" at ${expectedHead}. Check the branch in Git.`
  if (live) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped', warning }
  }
  // An unreadable ref does not prove deletion.
  if (await localBranchExists(repoPath, branchName, options).catch(() => true)) {
    return { warning }
  }
  return {
    branchDeleted: true,
    branchDeleteOutcome: 'deleted',
    warning: `Local branch "${branchName}" is missing after deletion. Its last known tip was ${expectedHead}.`
  }
}

export async function deleteBranchAfterWorktreeRemoval(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  if (options.forceBranchDelete === true) {
    // Force delete is reserved for failed-creation rollback.
    try {
      const outcome = await forceDeleteBranchViaGit(repoPath, branchName, options)
      if (outcome === 'checked-out') {
        return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
      }
      return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    } catch (error) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      const preservedHead =
        (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
      console.warn(
        `[git] Preserved local branch "${branchName}" after removing worktree (force delete failed)`,
        error
      )
      return {
        branchDeleted: false,
        branchDeleteOutcome: 'preserved',
        preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) }
      }
    }
  }

  let preservedHead = branchHead
  let checkedDefaults = false
  const runGit = (args: string[], cwd: string) =>
    gitExecFileAsync(args, gitExecOptions(cwd, options))
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    }
    // Read live tip before proving merge so compare-and-delete rejects concurrent commits.
    const liveHead = await readLiveLocalBranchHead(repoPath, branchName, options)
    if (!liveHead) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      throw new Error(`Could not resolve local branch "${branchName}".`)
    }
    if (isAlwaysProtectedBranch(branchName)) {
      return retainedDefaultBranch(branchName, 'protected')
    }
    // An automatic retry must never adopt a newer commit after compare-and-delete fails.
    preservedHead = liveHead
    const merged =
      verifiedMergedBranchMatches(branchName, liveHead, options.verifiedMergedBranch) ||
      (await localBranchHasNoUnmergedChanges({
        cwd: repoPath,
        branchName,
        branchOid: liveHead,
        refreshRemoteTargets: true,
        options
      }))
    if (merged) {
      const protection = await deleteBranchUnlessProtected(
        repoPath,
        branchName,
        liveHead,
        runGit,
        options
      )
      return protection
        ? retainedDefaultBranch(branchName, protection, liveHead)
        : { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    }
  } catch (error) {
    if (error instanceof BranchRecoveryError) {
      return branchRecoveryResult(repoPath, branchName, preservedHead, error, {
        ...options,
        signal: undefined
      })
    }
    if (error instanceof BranchCheckedOutError || isBranchCheckedOutInWorktreeError(error)) {
      return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    }
    checkedDefaults = error instanceof BranchMovedError
    console.warn(`[git] Preserved local branch "${branchName}" after removing worktree`, error)
  }
  // A preserved branch can be force-deleted automatically, so it needs the same check.
  const protection = checkedDefaults
    ? undefined
    : await defaultBranchProtection(repoPath, branchName, options)
  if (protection) {
    return retainedDefaultBranch(branchName, protection, preservedHead)
  }
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    preservedBranch: { branchName, ...(preservedHead ? { head: preservedHead } : {}) }
  }
}

export async function readLiveLocalBranchHead(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  try {
    // `refs/heads/` prevents branch names from looking like flags; `--` would start a pathspec in rev-parse.
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}^{commit}`],
      gitExecOptions(repoPath, options)
    )
    const head = stdout.trim()
    return head.length > 0 ? head : undefined
  } catch {
    return undefined
  }
}

async function forceDeleteBranchViaGit(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<'deleted' | 'checked-out'> {
  try {
    await gitExecFileAsync(['branch', '-D', '--', branchName], gitExecOptions(repoPath, options))
    return 'deleted'
  } catch (error) {
    if (isBranchCheckedOutInWorktreeError(error)) {
      return 'checked-out'
    }
    throw error
  }
}

export function forceDeletePendingBranch(
  repoPath: string,
  target: { branchName: string; head: string },
  options: GitWorktreeExecOptions,
  isPending: () => boolean
): Promise<void> {
  return forceDeleteLocalBranch(
    repoPath,
    target.branchName,
    target.head,
    (argv, cwd) =>
      gitExecFileAsync(argv, {
        ...gitExecOptions(cwd, options),
        terminationBarrier: true,
        ...(argv[0] === 'update-ref' && argv.includes('-d') ? { canStart: isPending } : {})
      }),
    options
  )
}

export async function forceDeleteLocalBranch(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }> = (
    args,
    cwd
  ) => gitExecFileAsync(args, gitExecOptions(cwd, options)),
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  if (!branchName || branchName.includes('\0')) {
    throw new Error(INVALID_BRANCH_NAME_MESSAGE)
  }
  if (!expectedHead) {
    throw new Error(missingSavedCommitMessage(branchName))
  }
  const protection = await deleteBranchUnlessProtected(
    repoPath,
    branchName,
    expectedHead,
    runGit,
    options
  )
  if (protection) {
    throw new Error(
      protection === 'protected' ? PROTECTED_BRANCH_MESSAGE : DEFAULT_BRANCH_UNVERIFIED_MESSAGE
    )
  }
}

async function deleteBranchUnlessProtected(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>,
  options: GitWorktreeExecOptions
): ReturnType<typeof defaultBranchProtection> {
  if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
    throw new BranchCheckedOutError(branchName)
  }
  // A merge-proof fetch or a packed-refs rewrite can change the default before deletion.
  const protection = await withRepoRefMaintenancePaused('branch-delete', async () => {
    const reason = await defaultBranchProtection(repoPath, branchName, options)
    if (reason) {
      return reason
    }
    try {
      await runGit(
        ['update-ref', '--no-deref', '-d', `refs/heads/${branchName}`, expectedHead],
        repoPath
      )
    } catch {
      throw new BranchMovedError(branchMovedMessage(branchName))
    }
    return undefined
  })
  if (protection) {
    return protection
  }
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      throw new BranchCheckedOutError(branchName)
    }
  } catch (error) {
    try {
      const restoreArgs = ['update-ref', '--no-deref', `refs/heads/${branchName}`, expectedHead, '']
      // Omit caller abort signal so a mid-flight cancellation cannot strand the deleted ref.
      await (options.signal
        ? gitExecFileAsync(
            restoreArgs,
            gitExecOptions(repoPath, {
              wslDistro: options.wslDistro,
              spawnOnWorkerThread: options.spawnOnWorkerThread
            })
          )
        : runGit(restoreArgs, repoPath))
    } catch (restoreError) {
      const message = `Could not restore local branch "${branchName}" at ${expectedHead} after deletion.`
      console.warn(`[git] ${message}`, restoreError)
      throw new BranchRecoveryError(message, restoreError)
    }
    throw new BranchRecoveryError(errorMessage(error), error, expectedHead)
  }
  try {
    await runGit(['config', '--remove-section', `branch.${branchName}`], repoPath)
  } catch {}
  return undefined
}

async function isLocalBranchCheckedOut(
  repoPath: string,
  branchName: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
  const adminUsage = await probeBranchUsageFromWorktreeAdmin(repoPath, branchName, adminOptions)
  if (adminUsage.status === 'free') {
    return false
  }
  if (adminUsage.status === 'in-use') {
    return true
  }
  // Listing would start that distro, and its worktree may hold the branch.
  if (await distroWorktreeWorkMayStart(repoPath, options.wslDistro)) {
    return true
  }
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], repoPath)
  const worktrees = parseWorktreeList(stdout)
  const foldBranch = adminUsage.caseInsensitive
    ? (name: string) => name.toLowerCase()
    : (name: string) => name
  const watchedBranches = new Set(adminUsage.watchedBranches.map(foldBranch))
  return (
    worktrees.some((worktree) =>
      watchedBranches.has(foldBranch(normalizeLocalBranchRef(worktree.branch)))
    ) ||
    isAnyBranchReservedByWorktreeOperation(
      repoPath,
      adminUsage.watchedBranches,
      worktrees,
      adminOptions,
      adminUsage.caseInsensitive
    )
  )
}
