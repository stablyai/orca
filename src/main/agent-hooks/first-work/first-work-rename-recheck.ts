import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveGitRouteForHost } from '../../providers/execution-host-provider-dispatch'
import { probeBranchUpstream, type GitExec } from '../../git/worktrees/checkout/branch-rename'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import type { FirstWorkAttempt, FirstWorkRenameVerdict } from './first-work-rename-attempts'
import type { FirstWorkVerdictBuilders } from './first-work-rename-verdicts'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import {
  guardWslUncPathAccess,
  wslStopTripwireForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { withCheckoutLock } from '../../git/worktrees/checkout/branch-switch'
import { gitConfigWrite } from '../../git/worktrees/creation/worktree-config-write'

/** The mutable guards with no awaits, so a caller can run them in the same turn as the mutation. */
export function syncRenameGuards(
  worktreeId: string,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  { stop, defer }: FirstWorkVerdictBuilders,
  target: 'branch' | 'title' = 'branch'
): FirstWorkRenameVerdict | null {
  attempt.assertIncarnation()
  if (!deps.getSettings().autoRenameBranchFromWork) {
    return {
      ...stop('setting-off', 'auto-rename was turned off during generation'),
      settles: false
    }
  }
  const repo = deps.getRepo(getRepoIdFromWorktreeId(worktreeId))
  if (!repo || resolveGitRouteForHost(getRepoExecutionHostId(repo)).kind !== 'local') {
    return { ...stop('unavailable', 'project route changed during generation'), settles: false }
  }
  if (isWslMoveRepoBlocked(repo)) {
    return defer('project-moving', 'a WSL move started before the branch rename')
  }
  if (target === 'branch' && !deps.canRenameOrcaCreatedBranch(worktreeId)) {
    return stop('name-chosen', 'worktree is not eligible for auto-rename', true)
  }
  return null
}

/** Side-effect-free form of {@link syncRenameGuards} for the runner's admission-time `canStart`. */
function renameGuardsPass(
  worktreeId: string,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt
): boolean {
  const repo = deps.getRepo(getRepoIdFromWorktreeId(worktreeId))
  return (
    attempt.isIncarnationCurrent() &&
    deps.getSettings().autoRenameBranchFromWork === true &&
    !!repo &&
    resolveGitRouteForHost(getRepoExecutionHostId(repo)).kind === 'local' &&
    !isWslMoveRepoBlocked(repo) &&
    deps.canRenameOrcaCreatedBranch(worktreeId)
  )
}

/** The Git-backed rechecks before the rename; the synchronous guards run again at child admission. */
async function recheckBeforeRename(
  worktreeId: string,
  currentBranch: string,
  exec: GitExec,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders
): Promise<FirstWorkRenameVerdict | null> {
  const { stop, defer } = verdicts
  attempt.assertIncarnation()
  const probe = await probeBranchUpstream(exec)
  // Read HEAD after the probe so the probe provably described `currentBranch`.
  const branchNow = await getGitCurrentBranchName(exec)
  if (branchNow !== currentBranch) {
    return defer(
      'branch-changed',
      `branch changed during generation (${currentBranch} -> ${branchNow ?? 'detached HEAD'})`
    )
  }
  if (probe.outcome === 'has-upstream') {
    return {
      ...stop('branch-pushed', `branch "${currentBranch}" was pushed during generation`),
      settles: false
    }
  }
  if (probe.outcome === 'probe-failed') {
    return defer('interrupted', `upstream probe failed after generation: ${probe.message}`)
  }
  return syncRenameGuards(worktreeId, deps, attempt, verdicts)
}

export function checkoutGitExec(checkoutPath: string): GitExec {
  return (args) => gitExecFileAsync(args, { cwd: checkoutPath })
}

/** macOS Git stores a composed name whatever spelling was requested, so read a decomposed one back. */
export async function storedBranchName(exec: GitExec, requested: string): Promise<string> {
  const composed = requested.normalize('NFC')
  if (requested === composed) {
    return requested
  }
  const stored = await getGitCurrentBranchName(exec)
  return stored?.normalize('NFC') === composed ? stored : requested
}

/** Git moves reflogs through one temp file per repository, so overlapping renames break each other. */
export async function withRepoRenameLock<T>(
  checkoutPath: string,
  run: () => Promise<T>
): Promise<T> {
  const commonDir = await guardWslUncPathAccess(checkoutPath, () =>
    resolveGitCommonDirectory(checkoutPath, {
      ...routeLocalGitOptions({ cwd: checkoutPath }),
      beforeTouch: wslStopTripwireForPath(checkoutPath)
    })
  ).catch(() => null)
  const renameInCheckout = () => withCheckoutLock(checkoutPath, run)
  // Repository first: a queued rename must not hold up a branch switch in its own checkout.
  return commonDir ? withCheckoutLock(commonDir, renameInCheckout) : renameInCheckout()
}

/** Recheck `checkoutPath` and rename its branch; call it under `withRepoRenameLock`. A verdict means the rename did not run. */
export async function renameCheckedOutBranch(
  worktreeId: string,
  checkoutPath: string,
  currentBranch: string,
  newBranch: string,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders
): Promise<FirstWorkRenameVerdict | null> {
  const exec = checkoutGitExec(checkoutPath)
  const blocked = await recheckBeforeRename(
    worktreeId,
    currentBranch,
    exec,
    deps,
    attempt,
    verdicts
  )
  if (blocked) {
    return blocked
  }
  try {
    // Name the source branch so a later checkout cannot redirect the rename. The runner runs
    // canStart after admission, immediately before spawning: the guards' final check point.
    await gitExecFileAsync(['branch', '-m', '--', currentBranch, newBranch], {
      cwd: checkoutPath,
      canStart: () => renameGuardsPass(worktreeId, deps, attempt)
    })
  } catch (error) {
    // Git exits 128 after moving the branch when another process holds the config lock.
    if ((await getGitCurrentBranchName(exec)) === (await storedBranchName(exec, newBranch))) {
      await gitConfigWrite(
        ['config', '--rename-section', `branch.${currentBranch}`, `branch.${newBranch}`],
        checkoutPath,
        {}
      ).catch(() => {})
      return null
    }
    const refused = syncRenameGuards(worktreeId, deps, attempt, verdicts)
    if (refused) {
      return refused
    }
    throw error
  }
  return null
}
