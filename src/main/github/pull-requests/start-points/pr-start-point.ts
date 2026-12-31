import { withGitHubRepoExecution } from '../../repositories/github-repository-identity'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { GhAccountBinding } from '#shared/github/accounts/account-binding'
import type { GitHubPrStartPoint, GitPushTarget } from '#shared/worktree/types'
import { localCompareBase } from '../../../git/remotes/compare-base-ref-fetch'
import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { gitFetchFailureReason } from '#shared/git/remotes/git-remote-error'
import { isTransientReviewHeadFetchError } from '../../../git/remotes/fetch-error-classification'
import { getPullRequestPushTarget } from '../../client/lookup/pull-request-push-target'
import {
  githubPullRequestHeadLocalRef,
  reviewHeadRemoteRefComponent
} from '#shared/worktree/hosted-review/review-head-tracking-ref'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { exitedWithCode1 } from '#shared/git/branches/git-optional-stdout'

type GitExec = (args: string[]) => Promise<{ stdout: string; stderr: string }>

type ResolveGitHubPrStartPointArgs = {
  repoPath: string
  prNumber: number
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  state?: string
  headSha?: string
  issueSourcePreference?: IssueSourcePreference
  connectionId?: string | null
  localGitOptions?: { wslDistro?: string; ghAccount?: GhAccountBinding }
  gitExec: GitExec
  fetchRemoteTrackingRef: (
    remote: string,
    branch: string,
    targetBranch: string
  ) => Promise<string | undefined>
  // Return the written durable ref so success never recomputes its remote identity.
  fetchPullRequestHeadRef: (
    remote: string,
    prNumber: number,
    targetBranch: string
  ) => Promise<{ localRef: string; compareBaseRef?: string }>
  resolveRemote: () => Promise<string>
}

type ResolveGitHubPrStartPointResult = GitHubPrStartPoint | { error: string }

/** The fetched head of a PR its branch no longer contains; null unless Git and the PR's own data both say so. */
async function fetchHeadMissingFromBranch(
  { fetchPullRequestHeadRef, gitExec, prNumber }: ResolveGitHubPrStartPointArgs,
  remote: string,
  prHeadSha: string,
  branchSha: string
): Promise<string | null> {
  try {
    const { localRef } = await fetchPullRequestHeadRef(remote, prNumber, '')
    const fetched = await gitExec(['rev-parse', '--verify', `${localRef}^{commit}`])
    // Cut-off history can hide that the branch contains the head.
    const shallow = await gitExec(['rev-parse', '--is-shallow-repository'])
    if (fetched.stdout.trim() !== prHeadSha || shallow.stdout.trim() !== 'false') {
      return null
    }
  } catch {
    return null
  }
  try {
    await gitExec(['merge-base', '--is-ancestor', prHeadSha, branchSha])
    return null
  } catch (error) {
    return exitedWithCode1(error) ? prHeadSha : null
  }
}

export async function resolveGitHubPrStartPoint(
  args: ResolveGitHubPrStartPointArgs
): Promise<ResolveGitHubPrStartPointResult> {
  return withGitHubRepoExecution(
    args.repoPath,
    args.connectionId,
    args.localGitOptions ?? {},
    async (): Promise<ResolveGitHubPrStartPointResult> => {
      let headRefName = args.headRefName?.trim() ?? ''
      let baseRefName = args.baseRefName?.trim() ?? ''
      let isCrossRepository = args.isCrossRepository === true
      let pushTarget: GitPushTarget | undefined
      let maintainerCanModify: boolean | undefined

      const resolvePushTarget = async (): Promise<void> => {
        if (pushTarget) {
          return
        }
        try {
          const resolved = await getPullRequestPushTarget(
            args.repoPath,
            args.prNumber,
            args.connectionId ?? null,
            args.localGitOptions ?? {},
            args.issueSourcePreference
          )
          pushTarget = resolved?.pushTarget
          maintainerCanModify = resolved?.maintainerCanModify
        } catch {
          // Missing fork metadata can block push-target discovery while the PR head ref remains fetchable.
          pushTarget = undefined
        }
      }

      if (!headRefName) {
        const { getWorkItem } = await import('../../client/fetch/get-work-item')
        const item = await getWorkItem(
          args.repoPath,
          args.prNumber,
          'pr',
          args.connectionId ?? null,
          args.localGitOptions ?? {},
          args.issueSourcePreference,
          { includeChecksSummary: false, omitMergeSettings: true }
        )
        if (!item || item.type !== 'pr') {
          return reviewStartPointFailure('github.prNotFound', { number: args.prNumber })
        }
        headRefName = (item.branchName ?? '').trim()
        baseRefName = (item.baseRefName ?? '').trim()
        if (!headRefName) {
          return reviewStartPointFailure('github.prHeadBranchMissing', { number: args.prNumber })
        }
        if (item.isCrossRepository === true) {
          isCrossRepository = true
        }
      }

      if (isCrossRepository) {
        await resolvePushTarget()
      }

      let remote: string
      try {
        remote = await args.resolveRemote()
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Could not resolve git remote.' }
      }

      const fetchPullRequestHeadSha = async (): Promise<
        { baseBranch: string; compareBaseRef?: string } | { error: string }
      > => {
        const pullRef = `refs/pull/${args.prNumber}/head`
        // Failed fetches return no ref path, so only soft-keep must independently resolve its identity.
        let softKeepLocalRefPromise: Promise<string | null> | undefined
        const resolveSoftKeepLocalRef = (): Promise<string | null> => {
          softKeepLocalRefPromise ??= (async () => {
            try {
              const { stdout } = await args.gitExec(['remote', 'get-url', remote])
              const remoteUrl = stdout.trim()
              if (!remoteUrl) {
                return null
              }
              return githubPullRequestHeadLocalRef(
                reviewHeadRemoteRefComponent(remote, remoteUrl),
                args.prNumber
              )
            } catch {
              return null
            }
          })()
          return softKeepLocalRefPromise
        }
        const resolveDurableHeadSha = async (localRef: string | null): Promise<string | null> => {
          if (!localRef) {
            return null
          }
          try {
            const { stdout } = await args.gitExec(['rev-parse', '--verify', `${localRef}^{commit}`])
            return stdout.trim() || null
          } catch {
            return null
          }
        }
        try {
          const { localRef, compareBaseRef } = await args.fetchPullRequestHeadRef(
            remote,
            args.prNumber,
            baseRefName
          )
          const sha = await resolveDurableHeadSha(localRef)
          if (!sha) {
            return reviewStartPointFailure('github.forkHeadUnresolved', { number: args.prNumber })
          }
          return { baseBranch: sha, ...(compareBaseRef ? { compareBaseRef } : {}) }
        } catch (error) {
          const message = errorMessage(error)
          // Reuse durable heads only for transient transport failures; deleted/auth/stale-relay errors stay actionable.
          if (isTransientReviewHeadFetchError(error)) {
            const localSha = await resolveDurableHeadSha(await resolveSoftKeepLocalRef())
            if (localSha) {
              console.warn(
                '[github:resolvePrStartPoint] PR head fetch failed; using durable local ref',
                {
                  remote,
                  prNumber: args.prNumber,
                  error: gitFetchFailureReason(message)
                }
              )
              const compareBaseRef = await localCompareBase(args.gitExec, remote, baseRefName)
              return { baseBranch: localSha, ...(compareBaseRef ? { compareBaseRef } : {}) }
            }
          }
          return reviewStartPointFailure('fetchFailed', {
            ref: pullRef,
            detail: gitFetchFailureReason(message)
          })
        }
      }

      // Upstream exposes fork heads through refs/pull/<N>/head even without a configured fork remote.
      if (isCrossRepository) {
        const result = await fetchPullRequestHeadSha()
        if ('error' in result) {
          return result
        }
        // Keep the contributor's branch name locally; push still targets the fork.
        return {
          ...result,
          headSha: result.baseBranch,
          branchNameOverride: headRefName,
          ...(pushTarget ? { pushTarget } : {}),
          ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
        }
      }

      let compareBaseRef: string | undefined
      try {
        compareBaseRef = await args.fetchRemoteTrackingRef(remote, headRefName, baseRefName)
      } catch (error) {
        const message = errorMessage(error)
        // Missing fork metadata can mimic a same-repo branch; only missing-ref errors allow pull-head fallback.
        if (isMissingRemoteRefGitError(error)) {
          const result = await fetchPullRequestHeadSha()
          if (!('error' in result)) {
            await resolvePushTarget()
            return {
              ...result,
              headSha: result.baseBranch,
              branchNameOverride: headRefName,
              ...(pushTarget ? { pushTarget } : {}),
              ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
            }
          }
          // Return the actionable pull-head fallback failure instead of the earlier branch miss.
          return result
        }
        return reviewStartPointFailure('fetchFailed', {
          ref: `${remote}/${headRefName}`,
          detail: gitFetchFailureReason(message)
        })
      }

      const remoteRef = `${remote}/${headRefName}`
      let headSha: string
      try {
        const { stdout } = await args.gitExec([
          'rev-parse',
          '--verify',
          `refs/remotes/${remoteRef}^{commit}`
        ])
        headSha = stdout.trim()
      } catch {
        return reviewStartPointFailure('remoteRefMissing', { ref: remoteRef })
      }
      if (!headSha) {
        return reviewStartPointFailure('github.headShaEmpty', { number: args.prNumber })
      }

      // Only the client knows which PR was picked: a number alone may name another repository's PR.
      const { state, headSha: prHeadSha } = args
      // A closed PR's branch was more likely rebased than its name reused.
      if (state === 'merged' && prHeadSha && prHeadSha !== headSha) {
        const prHead = await fetchHeadMissingFromBranch(args, remote, prHeadSha, headSha)
        if (prHead) {
          // The branch holds other work by now, so the workspace gets its own.
          return {
            baseBranch: prHead,
            ...(compareBaseRef ? { compareBaseRef } : {}),
            headSha: prHead
          }
        }
      }

      return {
        baseBranch: headSha,
        ...(compareBaseRef ? { compareBaseRef } : {}),
        headSha,
        branchNameOverride: headRefName,
        pushTarget: { remoteName: remote, branchName: headRefName }
      }
    }
  )
}
