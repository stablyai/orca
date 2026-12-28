import type { PRCheckDetail } from '../../../../../../src/shared/github/checks/check-types'
import type {
  GitLabAssignableUser,
  GitLabProjectRef
} from '../../../../../../src/shared/gitlab/gitlab-types'
import { isBrokenCheck } from '../../../../../../src/shared/source-control/checks/pr-checks-fix-prompt'
import { translate } from '../../../../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../../../../transport/rpc/unvalidated-rpc-request-port'
import {
  fetchGitLabMRDetails,
  fetchMergeGitLabMR,
  fetchRetryGitLabJob,
  fetchUpdateGitLabMR,
  fetchUpdateGitLabMRReviewers,
  fetchUpdateGitLabMRState
} from '../mobile-gitlab-mr-rpc'
import type { PrActionMutations } from './pr-action-mutation-contract'

const MAX_CONCURRENT_JOB_RETRIES = 4

export type GitLabReviewerMutationQueue = {
  tail: Promise<void>
}

export function createGitLabReviewerMutationQueue(): GitLabReviewerMutationQueue {
  return { tail: Promise.resolve() }
}

async function runWithConcurrency<Item, Result>(
  items: readonly Item[],
  limit: number,
  run: (item: Item) => Promise<Result>
): Promise<Result[]> {
  const results: Result[] = []
  let nextIndex = 0
  const workerCount = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await run(items[index]!)
      }
    })
  )
  return results
}

export function createGitLabPrActionMutations(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  options: {
    projectRef: GitLabProjectRef | null
    checks: readonly PRCheckDetail[]
    reviewers: readonly GitLabAssignableUser[]
    readAssignableUsers: () => readonly GitLabAssignableUser[]
    reviewerQueue?: GitLabReviewerMutationQueue
  }
): PrActionMutations {
  const { projectRef, checks, reviewers, readAssignableUsers } = options
  const queue = options.reviewerQueue ?? createGitLabReviewerMutationQueue()
  const resolveReviewerIds = (
    nextLogins: readonly string[],
    freshReviewers: readonly GitLabAssignableUser[]
  ): number[] | null => {
    const byLogin = new Map<string, number>()
    for (const user of [...readAssignableUsers(), ...reviewers, ...freshReviewers]) {
      if (typeof user.id === 'number') {
        byLogin.set(user.username.toLowerCase(), user.id)
      }
    }
    const ids: number[] = []
    for (const login of nextLogins) {
      const id = byLogin.get(login.toLowerCase())
      if (id === undefined) {
        return null
      }
      ids.push(id)
    }
    return ids
  }
  const enqueueReviewerUpdate = (
    iid: number,
    computeNext: (current: readonly string[]) => string[]
  ) => {
    const run = queue.tail.then(async () => {
      // GitLab replaces the whole reviewer list; serialize and read authoritative reviewers first so rapid toggles never drop existing reviewers.
      const fresh = await fetchGitLabMRDetails(client, worktreeId, {
        iid,
        projectRef,
        includeReviewDetails: true,
        // The user's reviewer toggle reads first; it may start the stopped WSL distro.
        wakeWslDistro: true
      })
      if (!fresh.ok || !fresh.result) {
        return {
          ok: false as const,
          error: fresh.ok
            ? translate(
                'pullRequest.gitlabActions.reviewerIdMissing',
                'Unable to resolve GitLab reviewer user ID.'
              )
            : fresh.error
        }
      }
      const currentReviewers = fresh.result.reviewers ?? []
      const next = computeNext(currentReviewers.map((r) => r.username))
      const reviewerIds = resolveReviewerIds(next, currentReviewers)
      if (!reviewerIds) {
        return {
          ok: false as const,
          error: translate(
            'pullRequest.gitlabActions.reviewerIdMissing',
            'Unable to resolve GitLab reviewer user ID.'
          )
        }
      }
      return fetchUpdateGitLabMRReviewers(client, worktreeId, {
        iid,
        reviewerIds,
        projectRef
      })
    })
    queue.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
  return {
    mergePR: (args) =>
      fetchMergeGitLabMR(client, worktreeId, {
        iid: args.prNumber,
        method: args.method,
        projectRef,
        expectedHeadSha: args.expectedHeadSha
      }),
    setPRAutoMerge: async () => ({
      ok: false,
      error: translate(
        'pullRequest.gitlabActions.autoMergeUnsupported',
        'Auto-merge is not available for GitLab merge requests.'
      )
    }),
    updatePRState: (args) =>
      fetchUpdateGitLabMRState(client, worktreeId, {
        iid: args.prNumber,
        state: args.state,
        projectRef
      }),
    markReadyForReview: (args) =>
      fetchUpdateGitLabMR(client, worktreeId, {
        iid: args.prNumber,
        updates: { readyForReview: true },
        projectRef
      }),
    markDraft: async () => ({
      ok: false,
      error: translate(
        'pullRequest.gitlabActions.markDraftUnsupported',
        'Marking as draft is not supported for GitLab merge requests.'
      )
    }),
    requestReviewers: (args) =>
      enqueueReviewerUpdate(args.prNumber, (current) => {
        const seen = new Set(current.map((login) => login.toLowerCase()))
        const added = args.reviewers.filter((login) => !seen.has(login.toLowerCase()))
        return [...current, ...added]
      }),
    removeReviewers: (args) =>
      enqueueReviewerUpdate(args.prNumber, (current) => {
        const drop = new Set(args.reviewers.map((login) => login.toLowerCase()))
        return current.filter((login) => !drop.has(login.toLowerCase()))
      }),
    rerunChecks: async () => {
      const jobs = new Map<number, GitLabProjectRef | null>()
      for (const check of checks) {
        if (isBrokenCheck(check) && typeof check.gitlabJobId === 'number') {
          jobs.set(check.gitlabJobId, check.gitlabJobProjectRef ?? projectRef)
        }
      }
      if (jobs.size === 0) {
        return {
          ok: false,
          error: translate(
            'pullRequest.gitlabActions.noRetryableJobs',
            'No retryable failed GitLab jobs found.'
          )
        }
      }
      const results = await runWithConcurrency(
        [...jobs.entries()],
        MAX_CONCURRENT_JOB_RETRIES,
        ([jobId, jobProjectRef]) =>
          fetchRetryGitLabJob(client, worktreeId, { jobId, projectRef: jobProjectRef })
      )
      return results.find((result) => !result.ok) ?? { ok: true }
    }
  }
}
