import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitPushTarget } from '#shared/worktree/types'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { isPositiveHostedReviewNumber } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { resolveGitHubReviewHeadRemote } from '../../github/pull-requests/start-points/review-head-remote'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  refusePushUntilForkIsKnown,
  releaseForkPushRoute,
  routeBranchPushToFork,
  type ForkPushRouteContext
} from './fork-push-route'
import { validateGitPushTarget } from './push-target-validation'
import { forkRemoteConfigQueueFor } from './worktree-push-target-materialization'

// Only stops waiting: killing a Git config write could leave its lock file behind.
const PUSH_ROUTE_WAIT_MS = 2_000

type WorktreeGitHost = {
  repo: Pick<Repo, 'issueSourcePreference' | 'ghAccount'> | null | undefined
  gitOptions: { wslDistro?: string }
}

/** Never rejects: a start or a create goes ahead without its push route. */
async function runPushRoute(
  worktreePath: string,
  { repo, gitOptions }: WorktreeGitHost,
  change: (context: ForkPushRouteContext) => Promise<void>
): Promise<void> {
  const work = async (): Promise<void> => {
    const execGit = (args: string[], cwd: string) => gitExecFileAsync(args, { cwd, ...gitOptions })
    await change({
      execGit,
      worktreePath,
      queueConfig: await forkRemoteConfigQueueFor(worktreePath, gitOptions),
      findMainRemote: () =>
        resolveGitHubReviewHeadRemote({
          repoPath: worktreePath,
          issueSourcePreference: repo?.issueSourcePreference,
          localGitOptions: { ...gitOptions, ghAccount: repo?.ghAccount },
          gitExec: (args) => execGit(args, worktreePath)
        }),
      validate: (target) => validateGitPushTarget(worktreePath, target, gitOptions)
    })
  }
  const running = work().catch((error: unknown) => {
    console.warn(`[git] failed to set where ${worktreePath} pushes:`, error)
  })
  if (!(await withTimeoutResult(running, PUSH_ROUTE_WAIT_MS)).ok) {
    console.warn(`[git] still setting where ${worktreePath} pushes`)
  }
}

export function routeWorktreePushToFork(
  worktreePath: string,
  target: GitPushTarget,
  host: WorktreeGitHost
): Promise<void> {
  return runPushRoute(worktreePath, host, (context) => routeBranchPushToFork(context, target))
}

/** `forkIsUnknown`: the PR comes from a fork whose address the host could not read. */
export function prepareCreatedWorktreePushRoute(
  worktreePath: string,
  args: { pushTarget?: GitPushTarget; forkIsUnknown: boolean; reusesUnlinkedBranch: boolean },
  host: WorktreeGitHost
): Promise<void> {
  const { pushTarget, forkIsUnknown, reusesUnlinkedBranch } = args
  if (pushTarget?.remoteUrl) {
    return routeWorktreePushToFork(worktreePath, pushTarget, host)
  }
  if (!pushTarget && forkIsUnknown) {
    return runPushRoute(worktreePath, host, refusePushUntilForkIsKnown)
  }
  // A branch kept from a removed workspace can still refuse pushes.
  return reusesUnlinkedBranch
    ? runPushRoute(worktreePath, host, (context) => releaseForkPushRoute(context, undefined))
    : Promise.resolve()
}

type ReviewMeta = Pick<WorktreeMeta, 'linkedPR' | 'pushTarget'>

/** Moves the branch's push route along when its review or fork changes; otherwise runs no Git. */
export async function updateWorktreePushRoute(
  worktreePath: string,
  before: Partial<ReviewMeta> | undefined,
  after: Partial<ReviewMeta>,
  host: WorktreeGitHost
): Promise<void> {
  const [previous, next] = [before?.pushTarget, after.pushTarget]
  const keepsTarget =
    previous?.remoteUrl === next?.remoteUrl && previous?.branchName === next?.branchName
  const keepsReview = (before?.linkedPR ?? null) === (after.linkedPR ?? null)
  const mayBeRouted = Boolean(
    previous?.remoteUrl || next?.remoteUrl || isPositiveHostedReviewNumber(before?.linkedPR)
  )
  if (!mayBeRouted || (keepsTarget && (next || keepsReview))) {
    return
  }
  const awaitsFork = !next && isPositiveHostedReviewNumber(after.linkedPR)
  await runPushRoute(worktreePath, host, async (context) => {
    await releaseForkPushRoute(context, previous, awaitsFork)
    if (next) {
      await routeBranchPushToFork(context, next)
    }
  })
}
