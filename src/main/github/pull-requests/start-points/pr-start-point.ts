import { withGitHubRepoExecution } from '../../repositories/github-repository-identity'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { GhAccountBinding } from '#shared/github/accounts/account-binding'
import type { GitHubPrStartPoint, GitPushTarget } from '#shared/worktree/types'
import { localCompareBase } from '../../../git/remotes/compare-base-ref-fetch'
import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { gitFetchFailureReason } from '#shared/git/remotes/git-remote-error'
import { isTransientReviewHeadFetchError } from '../../../git/remotes/fetch-error-classification'
import { recordPullRequestForkLookup } from './unknown-pull-request-forks'
import { getPullRequestPushTarget } from '../../client/lookup/pull-request-push-target'
import {
  githubPullRequestHeadLocalRef,
  reviewHeadRemoteRefComponent
} from '#shared/worktree/hosted-review/review-head-tracking-ref'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'
import { errorMessage } from '#shared/errors/error-message'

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

type PrBranches = { headRefName: string; baseRefName: string; isCrossRepository: boolean }
type PullHead = { baseBranch: string; compareBaseRef?: string }
type PushAccess = { pushTarget?: GitPushTarget; maintainerCanModify?: boolean }

async function lookUpPrBranches(
  args: ResolveGitHubPrStartPointArgs
): Promise<PrBranches | { error: string }> {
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
  const headRefName = (item.branchName ?? '').trim()
  const baseRefName = (item.baseRefName ?? '').trim()
  if (!headRefName) {
    return reviewStartPointFailure('github.prHeadBranchMissing', { number: args.prNumber })
  }
  return {
    headRefName,
    baseRefName,
    isCrossRepository: args.isCrossRepository === true || item.isCrossRepository === true
  }
}

async function findPushAccess(args: ResolveGitHubPrStartPointArgs): Promise<PushAccess> {
  try {
    const resolved = await getPullRequestPushTarget(
      args.repoPath,
      args.prNumber,
      args.connectionId ?? null,
      args.localGitOptions ?? {},
      args.issueSourcePreference
    )
    return {
      pushTarget: resolved?.pushTarget,
      maintainerCanModify: resolved?.maintainerCanModify
    }
  } catch {
    // Missing fork metadata can block push-target discovery while the PR head ref remains fetchable.
    return {}
  }
}

/** The durable ref an earlier fetch may have left; a failed fetch returns no path to it. */
async function softKeepLocalRef(
  args: ResolveGitHubPrStartPointArgs,
  remote: string
): Promise<string | null> {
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
}

async function readDurableHeadSha(
  args: ResolveGitHubPrStartPointArgs,
  localRef: string | null
): Promise<string | null> {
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

/** Upstream exposes fork heads through refs/pull/<N>/head even without a configured fork remote. */
async function fetchPullHead(
  args: ResolveGitHubPrStartPointArgs,
  remote: string,
  baseRefName: string
): Promise<PullHead | { error: string }> {
  try {
    const { localRef, compareBaseRef } = await args.fetchPullRequestHeadRef(
      remote,
      args.prNumber,
      baseRefName
    )
    const sha = await readDurableHeadSha(args, localRef)
    if (!sha) {
      return reviewStartPointFailure('github.forkHeadUnresolved', { number: args.prNumber })
    }
    return { baseBranch: sha, ...(compareBaseRef ? { compareBaseRef } : {}) }
  } catch (error) {
    const message = errorMessage(error)
    // Reuse durable heads only for transient transport failures; deleted/auth/stale-relay errors stay actionable.
    if (isTransientReviewHeadFetchError(error)) {
      const localSha = await readDurableHeadSha(args, await softKeepLocalRef(args, remote))
      if (localSha) {
        console.warn('[github:resolvePrStartPoint] PR head fetch failed; using durable local ref', {
          remote,
          prNumber: args.prNumber,
          error: gitFetchFailureReason(message)
        })
        const compareBaseRef = await localCompareBase(args.gitExec, remote, baseRefName)
        return { baseBranch: localSha, ...(compareBaseRef ? { compareBaseRef } : {}) }
      }
    }
    return reviewStartPointFailure('fetchFailed', {
      ref: `refs/pull/${args.prNumber}/head`,
      detail: gitFetchFailureReason(message)
    })
  }
}

/** Keeps the contributor's branch name locally; a push still targets the fork. */
function startAtPullHead(
  { repoPath, prNumber }: ResolveGitHubPrStartPointArgs,
  head: PullHead,
  headRefName: string,
  { pushTarget, maintainerCanModify }: PushAccess
): GitHubPrStartPoint {
  recordPullRequestForkLookup(
    repoPath,
    prNumber,
    pushTarget ? null : { branchName: headRefName, headSha: head.baseBranch }
  )
  return {
    ...head,
    headSha: head.baseBranch,
    branchNameOverride: headRefName,
    ...(pushTarget ? { pushTarget } : {}),
    ...(maintainerCanModify !== undefined ? { maintainerCanModify } : {})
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
      let branches: PrBranches = {
        headRefName: args.headRefName?.trim() ?? '',
        baseRefName: args.baseRefName?.trim() ?? '',
        isCrossRepository: args.isCrossRepository === true
      }
      if (!branches.headRefName) {
        const found = await lookUpPrBranches(args)
        if ('error' in found) {
          return found
        }
        branches = found
      }
      const { headRefName, baseRefName, isCrossRepository } = branches
      const forkPushAccess = isCrossRepository ? await findPushAccess(args) : {}

      let remote: string
      try {
        remote = await args.resolveRemote()
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Could not resolve git remote.' }
      }

      if (isCrossRepository) {
        const head = await fetchPullHead(args, remote, baseRefName)
        return 'error' in head ? head : startAtPullHead(args, head, headRefName, forkPushAccess)
      }

      let compareBaseRef: string | undefined
      try {
        compareBaseRef = await args.fetchRemoteTrackingRef(remote, headRefName, baseRefName)
      } catch (error) {
        const message = errorMessage(error)
        // Missing fork metadata can mimic a same-repo branch; only missing-ref errors allow pull-head fallback.
        if (isMissingRemoteRefGitError(error)) {
          const head = await fetchPullHead(args, remote, baseRefName)
          // Return the actionable pull-head fallback failure instead of the earlier branch miss.
          return 'error' in head
            ? head
            : startAtPullHead(args, head, headRefName, await findPushAccess(args))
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
