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
import {
  isPushTargetFreeForPrHead,
  isSettledPullRequest,
  type StartPointGitExec
} from './settled-pr-branch'

type ResolveGitHubPrStartPointArgs = {
  repoPath: string
  prNumber: number
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  state?: string
  issueSourcePreference?: IssueSourcePreference
  connectionId?: string | null
  localGitOptions?: { wslDistro?: string; ghAccount?: GhAccountBinding }
  gitExec: StartPointGitExec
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
      // Restoring a lost push target sends no name; a deleted branch must not become that target.
      const deletedIsFree = headRefName !== ''
      let settled = isSettledPullRequest(args.state)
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
        settled = isSettledPullRequest(item.state)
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

      const fetchPullRequestHeadSha = async (
        targetBranch = baseRefName
      ): Promise<{ baseBranch: string; compareBaseRef?: string } | { error: string }> => {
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
            targetBranch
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
              const compareBaseRef = await localCompareBase(args.gitExec, remote, targetBranch)
              return { baseBranch: localSha, ...(compareBaseRef ? { compareBaseRef } : {}) }
            }
          }
          return reviewStartPointFailure('fetchFailed', {
            ref: pullRef,
            detail: gitFetchFailureReason(message)
          })
        }
      }

      const startAtPullRequestHead = async (result: {
        baseBranch: string
        compareBaseRef?: string
      }): Promise<GitHubPrStartPoint> => {
        const headSha = result.baseBranch
        const keepsBranch =
          !settled ||
          (pushTarget
            ? await isPushTargetFreeForPrHead(args.gitExec, pushTarget, headSha, deletedIsFree)
            : !isCrossRepository && deletedIsFree)
        if (!keepsBranch) {
          return { ...result, headSha }
        }
        // Keep the contributor's branch name locally; push still targets the fork.
        return {
          ...result,
          headSha,
          branchNameOverride: headRefName,
          ...(pushTarget ? { pushTarget } : {}),
          ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
        }
      }

      // Upstream exposes fork heads through refs/pull/<N>/head even without a configured fork remote.
      if (isCrossRepository) {
        const result = await fetchPullRequestHeadSha()
        return 'error' in result ? result : startAtPullRequestHead(result)
      }

      let compareBaseRef: string | undefined
      try {
        compareBaseRef = await args.fetchRemoteTrackingRef(remote, headRefName, baseRefName)
      } catch (error) {
        const message = errorMessage(error)
        // Missing fork metadata can mimic a same-repo branch; only missing-ref errors allow pull-head fallback.
        if (isMissingRemoteRefGitError(error)) {
          const result = await fetchPullRequestHeadSha()
          // Return the actionable pull-head fallback failure instead of the earlier branch miss.
          if ('error' in result) {
            return result
          }
          await resolvePushTarget()
          return startAtPullRequestHead(result)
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

      if (settled) {
        const prHead = await fetchPullRequestHeadSha('')
        if ('error' in prHead) {
          return prHead
        }
        if (prHead.baseBranch !== headSha) {
          return {
            baseBranch: prHead.baseBranch,
            ...(compareBaseRef ? { compareBaseRef } : {}),
            headSha: prHead.baseBranch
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
