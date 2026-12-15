import { withGitHubRepoExecution } from '../../repositories/github-repository-identity'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import type { GhAccountBinding } from '../../../../shared/github/accounts/account-binding'
import type { GitHubPrStartPoint, GitPushTarget } from '../../../../shared/worktree/types'
import { fetchReviewHead, localCompareBase } from '../../../git/remotes/compare-base-ref-fetch'
import { isMissingRemoteRefGitError } from '../../../../shared/git/refs/git-missing-remote-ref'
import { isTransientReviewHeadFetchError } from '../../../git/remotes/fetch-error-classification'
import { getPullRequestPushTarget } from '../../client/lookup/pull-request-push-target'
import {
  githubPullRequestHeadLocalRef,
  reviewHeadRemoteRefComponent
} from '../../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { reviewStartPointFailure } from '../../../../shared/worktree/hosted-review/review-start-point-failure-copy'

type GitExec = (args: string[]) => Promise<{ stdout: string; stderr: string }>

type ResolveGitHubPrStartPointArgs = {
  repoPath: string
  prNumber: number
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  issueSourcePreference?: IssueSourcePreference
  connectionId?: string | null
  localGitOptions?: { wslDistro?: string; ghAccount?: GhAccountBinding }
  gitExec: GitExec
  fetchRemoteTrackingRef: (remote: string, branch: string, baseRefspec?: string) => Promise<void>
  // Return the written durable ref so success never recomputes its remote identity.
  fetchPullRequestHeadRef: (
    remote: string,
    prNumber: number,
    baseRefspec?: string
  ) => Promise<string>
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
          args.issueSourcePreference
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

      const compareBaseRef = baseRefName ? `refs/remotes/${remote}/${baseRefName}` : undefined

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
          const { head: localRef, ...comparison } = await fetchReviewHead(
            (base) => args.fetchPullRequestHeadRef(remote, args.prNumber, base),
            args.gitExec,
            baseRefName,
            compareBaseRef
          )
          const sha = await resolveDurableHeadSha(localRef)
          if (!sha) {
            return reviewStartPointFailure('github.forkHeadUnresolved', { number: args.prNumber })
          }
          return { baseBranch: sha, ...comparison }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          // Reuse durable heads only for transient transport failures; deleted/auth/stale-relay errors stay actionable.
          if (isTransientReviewHeadFetchError(error)) {
            const localSha = await resolveDurableHeadSha(await resolveSoftKeepLocalRef())
            if (localSha) {
              console.warn(
                '[github:resolvePrStartPoint] PR head fetch failed; using durable local ref',
                {
                  remote,
                  prNumber: args.prNumber,
                  error: message.split('\n')[0]
                }
              )
              return {
                baseBranch: localSha,
                ...(await localCompareBase(args.gitExec, compareBaseRef))
              }
            }
          }
          return reviewStartPointFailure('fetchFailed', {
            ref: pullRef,
            detail: message.split('\n')[0]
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

      let resolvedBase: string | undefined
      try {
        const result = await fetchReviewHead(
          (base) => args.fetchRemoteTrackingRef(remote, headRefName, base),
          args.gitExec,
          baseRefName,
          compareBaseRef
        )
        resolvedBase = result.compareBaseRef
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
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
          detail: message.split('\n')[0]
        })
      }

      const remoteRef = `${remote}/${headRefName}`
      let headSha: string
      try {
        const { stdout } = await args.gitExec(['rev-parse', '--verify', remoteRef])
        headSha = stdout.trim()
      } catch {
        return reviewStartPointFailure('remoteRefMissing', { ref: remoteRef })
      }
      if (!headSha) {
        return reviewStartPointFailure('github.headShaEmpty', { number: args.prNumber })
      }

      return {
        baseBranch: headSha,
        ...(resolvedBase ? { compareBaseRef: resolvedBase } : {}),
        headSha,
        branchNameOverride: headRefName,
        pushTarget: { remoteName: remote, branchName: headRefName }
      }
    }
  )
}
