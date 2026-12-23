import * as z from 'zod'
import type {
  GitLabAssignableUser,
  GitLabProjectRef,
  GitLabWorkItemDetails
} from '../../../../../src/shared/gitlab/gitlab-types'
import type { HostedReviewProvider } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { salvagingArray } from '../../../../../src/shared/validation/zod-salvage'
import { translate } from '../../../i18n/mobile-i18n'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import {
  fetchMobileHostedReviewEligibility,
  mobileRepoSelectorFromWorktreeId
} from '../creation/mobile-hosted-review-service'
import { fetchGithubRepoSlug, type GitHubPrReadOutcome } from '../github-operations/github-pr-rpc'
import {
  gitlabJobTraceSchema,
  gitlabMrDetailsSchema,
  gitlabUserSchema,
  HOSTED_REVIEW_PROVIDERS
} from './mobile-gitlab-mr-schemas'

export {
  fetchAddGitLabMRComment,
  fetchMergeGitLabMR,
  fetchResolveGitLabMRDiscussion,
  fetchRetryGitLabJob,
  fetchUpdateGitLabMR,
  fetchUpdateGitLabMRReviewers,
  fetchUpdateGitLabMRState
} from './mobile-gitlab-mr-mutations'

const hostedReviewDetectProviderRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'hostedReview.detect-provider',
    method: 'hostedReview.detectProvider',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'hosted-review-provider',
      z.enum(HOSTED_REVIEW_PROVIDERS).catch('unsupported')
    )
  })
)

const gitlabMrDetailsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-sidebar-details',
    method: 'gitlab.workItemDetails',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-mr-details', gitlabMrDetailsSchema)
  })
)

const gitlabJobTraceRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-job-trace',
    method: 'gitlab.jobTrace',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-job-trace', gitlabJobTraceSchema)
  })
)

const gitlabAssignableUsersRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-assignable-users',
    method: 'gitlab.listAssignableUsers',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-assignable-users', salvagingArray(gitlabUserSchema))
  })
)

async function settleRead<Value>(
  method: string,
  interpret: (reply: RpcResponse) => Value,
  send: () => Promise<RpcResponse>
): Promise<GitHubPrReadOutcome<Value>> {
  const fallback = translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', {
    method
  })
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : fallback }
  }
  try {
    return { ok: true, result: interpret(reply) }
  } catch (error) {
    return {
      ok: false,
      error: !reply.ok
        ? refusedRpcMessageOrFallback(error, fallback)
        : error instanceof Error
          ? error.message
          : fallback
    }
  }
}

function isProviderMethodUnavailable(reply: RpcResponse): boolean {
  if (reply.ok) {
    return false
  }
  const code = reply.error.code.toLowerCase()
  const message = reply.error.message.toLowerCase()
  return (
    code === 'method_not_found' ||
    code === 'not_found' ||
    code === 'forbidden' ||
    message.includes('not available to mobile') ||
    message.includes('unknown method')
  )
}

function toHostedReviewProvider(value: string): HostedReviewProvider {
  switch (value) {
    case 'github':
    case 'gitlab':
    case 'bitbucket':
    case 'azure-devops':
    case 'gitea':
    case 'unsupported':
      return value
    default:
      return 'unsupported'
  }
}

/** Detect the workspace's hosted review provider using Desktop precedence, with fallback for older hosts. */
export async function detectMobileHostedReviewProvider(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<GitHubPrReadOutcome<HostedReviewProvider>> {
  const repo = mobileRepoSelectorFromWorktreeId(worktreeId)
  let reply: RpcResponse
  try {
    reply = await hostedReviewDetectProviderRead.request(client, { repo })
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', {
              method: 'hostedReview.detectProvider'
            })
    }
  }
  if (reply.ok) {
    try {
      return { ok: true, result: hostedReviewDetectProviderRead.interpret(reply) }
    } catch {
      return { ok: true, result: 'unsupported' }
    }
  }
  if (!isProviderMethodUnavailable(reply)) {
    return {
      ok: false,
      error: refusedRpcMessageOrFallback(
        new Error(reply.error.message),
        translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', {
          method: 'hostedReview.detectProvider'
        })
      )
    }
  }
  // Older hosts lack hostedReview.detectProvider; 'refs/heads/' satisfies requiredString while stripping to '' so eligibility detects the forge without network review lookups.
  const eligibility = await fetchMobileHostedReviewEligibility(client, worktreeId, {
    branch: 'refs/heads/'
  }).catch(() => null)
  if (eligibility) {
    const provider = toHostedReviewProvider(eligibility.provider)
    if (provider !== 'unsupported') {
      return { ok: true, result: provider }
    }
  }
  const slug = await fetchGithubRepoSlug(client, worktreeId)
  if (!slug.ok) {
    return slug
  }
  return { ok: true, result: slug.result !== null ? 'github' : 'unsupported' }
}

export function fetchGitLabMRDetails(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    iid: number
    projectRef?: GitLabProjectRef | null
    includeReviewDetails?: boolean
    /** An action's read (Refresh, after a write): may start the host's stopped WSL distro (E9). */
    wakeWslDistro?: boolean
  }
): Promise<GitHubPrReadOutcome<GitLabWorkItemDetails | null>> {
  return settleRead(gitlabMrDetailsRead.operation.method, gitlabMrDetailsRead.interpret, () =>
    gitlabMrDetailsRead.request(client, {
      repo: mobileRepoSelectorFromWorktreeId(worktreeId),
      iid: args.iid,
      type: 'mr',
      ...(args.projectRef ? { projectRef: args.projectRef } : {}),
      ...(args.includeReviewDetails !== undefined
        ? { includeReviewDetails: args.includeReviewDetails }
        : {}),
      // Mobile disables GitLab comment edit/delete; skip uncached `glab api user` viewer lookup.
      markViewerComments: false,
      ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
    })
  )
}

export async function fetchGitLabJobTrace(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { jobId: number; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrReadOutcome<string>> {
  const read = await settleRead(
    gitlabJobTraceRead.operation.method,
    gitlabJobTraceRead.interpret,
    () =>
      gitlabJobTraceRead.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        jobId: args.jobId,
        ...(args.projectRef ? { projectRef: args.projectRef } : {}),
        logExcerpt: true
      })
  )
  if (!read.ok) {
    return read
  }
  return read.result.ok
    ? { ok: true, result: read.result.trace }
    : { ok: false, error: read.result.error }
}

export function fetchGitLabAssignableUsers(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  wakeWslDistro = false
): Promise<GitHubPrReadOutcome<GitLabAssignableUser[]>> {
  return settleRead(
    gitlabAssignableUsersRead.operation.method,
    gitlabAssignableUsersRead.interpret,
    () =>
      gitlabAssignableUsersRead.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        ...(wakeWslDistro ? { wakeWslDistro: true } : {})
      })
  )
}
