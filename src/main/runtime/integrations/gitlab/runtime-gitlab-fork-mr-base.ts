import { localCompareBase } from '../../../git/remotes/compare-base-ref-fetch'
import type { Repo } from '../../../../shared/repository/repo-types'
import { gitFetchFailureReason } from '#shared/git/remotes/git-remote-error'
import {
  gitlabMergeRequestHeadLocalRef,
  reviewHeadRemoteRefComponent
} from '../../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { isTransientReviewHeadFetchError } from '../../../git/remotes/fetch-error-classification'
import { fetchGitLabMergeRequestHeadRef } from '../../../gitlab/merge-requests/mr-head-tracking-ref'
import { reviewStartPointFailure } from '../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
import { errorMessage } from '../../../../shared/errors/error-message'
type GitExec = (args: string[]) => Promise<{ stdout: string }>

export async function resolveRuntimeGitLabForkMrBase(args: {
  repo: Repo
  remote: string
  mrIid: number
  localGitExecOptions?: { cwd: string; wslDistro?: string }
  gitExec: GitExec
  targetBranch: string
}): Promise<{ baseBranch: string; compareBaseRef?: string } | { error: string }> {
  const mrRef = `refs/merge-requests/${args.mrIid}/head`
  let softKeepLocalRefPromise: Promise<string | null> | undefined
  const resolveSoftKeepLocalRef = (): Promise<string | null> => {
    softKeepLocalRefPromise ??= (async () => {
      try {
        const { stdout } = await args.gitExec(['remote', 'get-url', args.remote])
        const remoteUrl = stdout.trim()
        return remoteUrl
          ? gitlabMergeRequestHeadLocalRef(
              reviewHeadRemoteRefComponent(args.remote, remoteUrl),
              args.mrIid
            )
          : null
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
    const { localRef, compareBaseRef } = await fetchGitLabMergeRequestHeadRef(
      args.repo,
      args.remote,
      args.mrIid,
      args.targetBranch,
      args.localGitExecOptions ? { localGitExecOptions: args.localGitExecOptions } : {}
    )
    const sha = await resolveDurableHeadSha(localRef)
    if (!sha) {
      return reviewStartPointFailure('gitlab.forkHeadUnresolved', { number: args.mrIid })
    }
    return {
      baseBranch: sha,
      ...(compareBaseRef ? { compareBaseRef } : {})
    }
  } catch (error) {
    const message = errorMessage(error)
    if (isTransientReviewHeadFetchError(error)) {
      const localSha = await resolveDurableHeadSha(await resolveSoftKeepLocalRef())
      if (localSha) {
        console.warn(
          '[runtime:resolveManagedMrBase] MR head fetch failed; using durable local ref',
          { remote: args.remote, mrIid: args.mrIid, error: gitFetchFailureReason(message) }
        )
        const compareBaseRef = await localCompareBase(args.gitExec, args.remote, args.targetBranch)
        return {
          baseBranch: localSha,
          ...(compareBaseRef ? { compareBaseRef } : {})
        }
      }
    }
    return reviewStartPointFailure('fetchFailed', {
      ref: mrRef,
      detail: gitFetchFailureReason(message)
    })
  }
}
