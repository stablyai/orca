import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import {
  QuiboOwnPullRequestsSchema,
  type QuiboOwnPullRequests
} from '../../../../shared/quibo/own-pull-requests'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { Repo } from '../../../../shared/repository/repo-types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { readOriginRepository } from './quibo-origin-repository'

/** Orca lists a fork's upstream pull requests, unless its own setting says `origin`. */
export function needsOwnPullRequests(repo: Repo): boolean {
  return (
    repo.gitRemoteIdentity?.remoteName === 'upstream' && repo.issueSourcePreference !== 'origin'
  )
}

export type QuiboOwnPullRequestList =
  | { status: 'ready'; items: readonly GitHubWorkItem[] }
  | Exclude<QuiboOwnPullRequests, { status: 'ready' }>
  | { status: 'not-github' }

/** The pull requests of the fork itself. */
export async function listOwnPullRequests(
  repo: Repo,
  args: { query: string; limit: number; noCache: boolean }
): Promise<QuiboOwnPullRequestList> {
  const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
  if (!target) {
    return { status: 'unavailable' }
  }
  const repository = await readOriginRepository(repo)
  if (!repository) {
    return { status: 'not-github' }
  }
  try {
    const answer = QuiboOwnPullRequestsSchema.parse(
      await callRuntimeRpc<unknown>(
        target,
        'quibo.listOwnPullRequests',
        {
          ...args,
          repository,
          ...(repo.ghAccount?.host === repository.split('/')[0]
            ? { ghAccount: repo.ghAccount }
            : {})
        },
        { timeoutMs: 30_000 }
      )
    )
    return answer.status === 'ready'
      ? {
          status: 'ready',
          items: answer.items.map((item) => ({
            ...item,
            repoId: repo.id,
            repoHostId: getRepoExecutionHostId(repo)
          }))
        }
      : answer
  } catch (error) {
    return {
      status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'needs-update' : 'unavailable'
    }
  }
}
