import { join } from 'node:path'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import {
  SUBMODULE_DIRTY_REMOVAL_DETAIL,
  SUBMODULE_REMOVAL_REFUSAL
} from '../../../../shared/worktree/removal/removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { isAtOrInsideLink } from '../../../../shared/git/paths/git-shared-link-rows'
import type {
  GitWorktreeExecOptions,
  RemoveWorktreeOptions,
  WorktreeRemovalPreflightOptions
} from '../worktree-operation-options'
import {
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  gitExecOptions
} from '../worktree-operation-options'
import { hasWorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'
import {
  SUBMODULE_CHECK_CONCURRENCY,
  hasUnpushedLocalCommits,
  readGitlinkPaths,
  readWorktreeSubmodules
} from './worktree-submodule-repositories'

export async function assertWindowsCheckoutMissing(worktreePath: string): Promise<void> {
  if (!(await isWorktreePathMissing(worktreePath))) {
    throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
  }
}

/** A merged-review proof must still identify HEAD after the final removal guards have awaited. */
export async function assertVerifiedMergedCheckoutHead(
  worktreePath: string,
  options: RemoveWorktreeOptions
): Promise<void> {
  const proof = options.verifiedMergedBranch
  if (!proof) {
    return
  }
  const { execution } = removalCheckExecution(worktreePath, options)
  const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', 'HEAD^{commit}'], {
    ...execution,
    admissionExempt: true
  })
  if (stdout.trim().toLowerCase() !== proof.headOid.toLowerCase()) {
    throw new Error(
      'Checkout HEAD changed after merged-review verification; the workspace was kept.'
    )
  }
}

export async function assertWorktreeCleanForRemoval(
  worktreePath: string,
  force = false,
  options: WorktreeRemovalPreflightOptions = {},
  adminDirectory?: string
): Promise<void> {
  if (force) {
    return
  }

  const { ignoredUntrackedPaths = [], ...gitOptions } = options
  const { hostWorktreePath, execution: hostExecution } = removalCheckExecution(
    worktreePath,
    gitOptions
  )
  const execution = adminDirectory
    ? {
        ...hostExecution,
        env: { ...process.env, GIT_DIR: join(worktreePath, '.git'), GIT_WORK_TREE: worktreePath }
      }
    : hostExecution
  // Native Windows deletion bypasses Git, so Git's refusal must hold here, before any status read.
  if (
    adminDirectory &&
    (await containsSubmoduleCheckout(worktreePath, execution, adminDirectory))
  ) {
    throw new Error(SUBMODULE_DIRTY_REMOVAL_DETAIL)
  }
  // Windows refused above; elsewhere a failed probe leaves the decision to Git's refusal and the delete-slot recheck.
  const readSubmoduleCheckoutGitDir = async (): Promise<string | null> => {
    if (adminDirectory) {
      return null
    }
    const gitDir = await resolveGitDir(worktreePath, gitOptions)
    const found = await containsSubmoduleCheckout(hostWorktreePath, execution, gitDir).catch(
      () => false
    )
    return found ? gitDir : null
  }
  const useNullTerminatedStatus = ignoredUntrackedPaths.length > 0
  const { stdout } = await gitExecFileAsync(cleanStatusArgs(useNullTerminatedStatus), execution)
  // Use the same entries for the verdict and the error message.
  const blockingEntries = useNullTerminatedStatus
    ? getBlockingUntrackedStatusEntries(stdout, ignoredUntrackedPaths)
    : null
  if (blockingEntries ? blockingEntries.length === 0 : !stdout.trim()) {
    // Removal forces past Git's submodule refusal only if no submodule work is lost; else refuse before teardown.
    const gitDir = await readSubmoduleCheckoutGitDir()
    if (gitDir && !(await canForceRemoveWorktreeSubmodules(hostWorktreePath, gitDir, execution))) {
      throw new Error(SUBMODULE_REMOVAL_REFUSAL)
    }
    return
  }

  const blockingStatus = blockingEntries ? blockingEntries.join('\n') : stdout
  if (await readSubmoduleCheckoutGitDir()) {
    // Force Delete also destroys submodule-only commits; put that detail before stdout for the formatter.
    throw new Error(`${SUBMODULE_DIRTY_REMOVAL_DETAIL}\n${blockingStatus.trim()}`)
  }

  // Render filtered entries without raw NULs or tolerated shared links.
  throw Object.assign(new Error('Worktree has uncommitted or untracked changes.'), {
    stdout: blockingStatus
  })
}

/**
 * Rechecked inside the delete slot after Git refuses a submodule checkout: force is safe only when
 * no submodule work would be lost and the checkout is still clean.
 */
export async function recheckSubmoduleCheckoutBeforeForce(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const { hostWorktreePath, execution } = removalCheckExecution(worktreePath, options)
  if (
    !(await canForceRemoveWorktreeSubmodules(
      hostWorktreePath,
      await resolveGitDir(worktreePath, options),
      execution
    ))
  ) {
    return false
  }
  // Status reads last: a submodule commit made during the scan shows here as a moved gitlink.
  const status = await gitExecFileAsync(booleanCleanStatusArgs(), execution).catch(() => null)
  return status !== null && !status.stdout.trim()
}

function removalCheckExecution(
  worktreePath: string,
  options: GitWorktreeExecOptions
): { hostWorktreePath: string; execution: GitExecOptions } {
  return {
    hostWorktreePath: resolveWorktreeHostPath(worktreePath, options) ?? worktreePath,
    execution: {
      ...gitExecOptions(worktreePath, options),
      timeout: options.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
    }
  }
}

function cleanStatusArgs(nullTerminated: boolean): string[] {
  return [
    '-c',
    'core.quotePath=false',
    'status',
    '--porcelain',
    ...(nullTerminated ? ['-z'] : []),
    '--untracked-files=all',
    // User ignore-submodules config must not hide edits from the dirty check.
    '--ignore-submodules=none'
  ]
}

function booleanCleanStatusArgs(): string[] {
  return [
    'status',
    '--porcelain',
    '--untracked-files=normal',
    '--no-renames',
    '--ignore-submodules=none'
  ]
}

/**
 * True only when `git worktree remove --force` loses no submodule work: every checked-out submodule
 * is clean and holds no at-risk ignored files, and no submodule repository has unpushed local commits.
 */
async function canForceRemoveWorktreeSubmodules(
  hostWorktreePath: string,
  adminDirectory: string,
  execution: GitExecOptions
): Promise<boolean> {
  // One deadline for the whole check; finding work also aborts the checks still running.
  const refused = new AbortController()
  const signal = AbortSignal.any([
    refused.signal,
    AbortSignal.timeout(WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS),
    ...(execution.signal ? [execution.signal] : [])
  ])
  const bounded = { ...execution, signal }
  const losesNoWork = async (): Promise<boolean> => {
    const submodules = await readWorktreeSubmodules(hostWorktreePath, adminDirectory, bounded)
    if (!submodules) {
      return false
    }
    const checks = [
      ...submodules.checkouts.map(
        (checkout) => () => hasSubmoduleCheckoutLocalWork(checkout, bounded)
      ),
      ...[...submodules.repositories].map(
        (repository) => () => hasUnpushedLocalCommits(repository, bounded)
      )
    ]
    await forEachWithConcurrency(checks, SUBMODULE_CHECK_CONCURRENCY, async (losesWork) => {
      if (!signal.aborted && (await losesWork())) {
        refused.abort()
      }
    })
    return !signal.aborted
  }
  try {
    // File reads take no signal, so the wait itself must end at the deadline.
    return await waitForPromiseWithSignal(losesNoWork(), signal)
  } catch {
    return false
  } finally {
    // A failed check rejects early; stop the remaining workers from spawning Git processes.
    refused.abort()
  }
}

/** Parent status defers to each submodule's own ignore and untracked-files config, so check it directly. */
async function hasSubmoduleCheckoutLocalWork(
  checkout: string,
  execution: GitExecOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(booleanCleanStatusArgs(), {
    ...execution,
    cwd: checkout
  })
  if (stdout.trim()) {
    return true
  }
  // Git never deleted ignored files inside submodules (it refused the removal), so refuse rather than lose them.
  const ignoredFiles = await readWorktreeAtRiskLocalFiles({
    worktreePath: checkout,
    mainCheckoutPath: null,
    gitOptions: {
      wslDistro: execution.wslDistro,
      signal: execution.signal,
      admissionTier: execution.admissionTier
    }
  })
  return hasWorktreeAtRiskLocalFiles(ignoredFiles)
}

/** Git's own refusal test: submodule repositories under the admin directory, or a gitlink checked out with its `.git`. */
async function containsSubmoduleCheckout(
  hostWorktreePath: string,
  execution: GitExecOptions,
  adminDirectory: string | null
): Promise<boolean> {
  if (adminDirectory && !(await isWorktreePathMissing(join(adminDirectory, 'modules')))) {
    return true
  }
  for (const gitlink of await readGitlinkPaths(execution)) {
    if (!(await isWorktreePathMissing(join(hostWorktreePath, gitlink, '.git')))) {
      return true
    }
  }
  return false
}

/** Exclude only the untracked shared links tolerated by the caller. */
function getBlockingUntrackedStatusEntries(
  status: string,
  ignoredUntrackedPaths: readonly string[]
): string[] {
  const ignored = ignoredUntrackedPaths
    .map((entry) =>
      entry
        .trim()
        .replace(/^[\\/]+/, '')
        .replace(/\\/g, '/')
    )
    .filter((entry) => entry && !entry.split('/').includes('..'))
  return status
    .split('\0')
    .filter(Boolean)
    .filter((entry) => !entry.startsWith('?? ') || !isAtOrInsideLink(entry.slice(3), ignored))
}
