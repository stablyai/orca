import { GITHUB_CONNECTION_CHANGED, githubOperationResponse } from './github-target-invocation'
import { captureMobilePRCheckContract } from '../pull-request/checks/pr-check-observation-contract'
import { acceptPRCheckObservation } from '../../../../../src/shared/github/checks/complete-pr-check-owner'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { withGitHubTargetOperation } from './github-work-item-operation'
import { requireGitHubWorkItemTargetDetails } from '../../../../../src/shared/github/work-items/work-item-target'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../src/shared/github/checks/check-types'
import type { GitHubAssignableUser } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../src/shared/github/repositories/repository-identity'
import type { GitHubWorkItemDetails } from '../../../../../src/shared/github/work-items/work-item-types'
import type { HostedReviewInfo } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { mobileRepoSelectorFromWorktreeId } from '../creation/mobile-hosted-review-service'
import {
  githubPrAssignableUsersRead,
  githubPrCheckDetailsRead,
  githubPrChecksRead,
  githubPrForBranchRead,
  githubPrRepoSlugRead,
  githubPrWorkItemDetailsRead,
  hostedReviewBranchLookupRead
} from './github-pr-read-operations'
import {
  unableToLoadPrDetailsMessage,
  type GitHubPrSettleableOperation
} from './github-pr-mutation-outcome'
import { githubPrRequestParams, type GitHubPrRepoSlug } from './github-pr-repo-slug'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { translate } from '../../../i18n/mobile-i18n'
import type { HostReadIntent } from '../../../query/host-read-intent'
import {
  prForBranchIntentParams,
  resolveGithubPrForBranchOutcome,
  type GitHubPrForBranchRead
} from '../pr-for-branch-revalidation'

export type GitHubPrReadOutcome<T> = { ok: true; result: T } | { ok: false; error: string }

// Refusals without text use method fallback; decode/in-band upstream errors preserve their own text.
function githubPrFailureText(reply: RpcResponse, error: unknown, fallback: string): string {
  if (!reply.ok) {
    return refusedRpcMessageOrFallback(error, fallback)
  }
  return error instanceof Error ? error.message : fallback
}

async function settleGithubPrRead<Value>(
  read: GitHubPrSettleableOperation<Value>,
  send: () => Promise<RpcResponse>
): Promise<GitHubPrReadOutcome<Value>> {
  const fallback = translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', {
    method: read.operation.method
  })
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    // A transport drop surfaces its own message verbatim, empty included.
    return { ok: false, error: error instanceof Error ? error.message : fallback }
  }
  try {
    return { ok: true, result: read.interpret(reply) }
  } catch (error) {
    return { ok: false, error: githubPrFailureText(reply, error, fallback) }
  }
}

// Gate the PR icon on a GitHub remote independently of whether this branch has an open PR.
export function fetchGithubRepoSlug(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<GitHubPrReadOutcome<GitHubPrRepoSlug | null>> {
  return settleGithubPrRead(githubPrRepoSlugRead, () =>
    githubPrRepoSlugRead.request(
      client,
      githubPrRequestParams(githubPrRepoSlugRead.operation.method, worktreeId, {})
    )
  )
}

export function fetchHostedReviewForBranch(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    branch: string
    linkedGitHubPR?: number | null
    linkedGitLabMR?: number | null
    currentHeadOid?: string | null
    force?: boolean
    userRefresh?: boolean
  }
): Promise<GitHubPrReadOutcome<HostedReviewInfo | null>> {
  return settleGithubPrRead(hostedReviewBranchLookupRead, () =>
    hostedReviewBranchLookupRead.request(client, {
      repo: mobileRepoSelectorFromWorktreeId(worktreeId),
      branch: args.branch,
      linkedGitHubPR: args.linkedGitHubPR ?? null,
      ...(args.linkedGitLabMR !== undefined ? { linkedGitLabMR: args.linkedGitLabMR } : {}),
      ...(args.currentHeadOid ? { currentHeadOid: args.currentHeadOid } : {}),
      ...(args.force ? { force: true } : {}),
      // The user's Refresh alone may start the host's stopped WSL distro (E9).
      ...(args.userRefresh ? { userRefresh: true, wakeWslDistro: true } : {}),
      // Why: the mobile PR sidebar is only ever open on the selected worktree,
      // so it belongs in the host's fast re-check tier (#11532).
      active: true
    })
  )
}

// Raise decoded upstream-error here so the sidebar retains host text; it is not a protocol decode failure.
export async function fetchPRForBranch(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    branch: string
    linkedPRNumber?: number | null
    fallbackPRNumber?: number | null
    acceptMergedFallbackPR?: boolean
    currentHeadOid?: string | null
    // An action's read: re-learn host status, and join no host lookup begun before it.
    refresh?: boolean
    intent?: HostReadIntent
  }
): Promise<GitHubPrForBranchRead> {
  return observe(true, args.refresh === true)
  async function observe(adopt: boolean, refresh = false): Promise<GitHubPrForBranchRead> {
    const contract = await captureMobilePRCheckContract(
      client,
      {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId)
      },
      refresh
    )
    try {
      let sourceMismatch = false
      const read = await settleGithubPrRead(
        {
          operation: githubPrForBranchRead.operation,
          interpret: (reply) =>
            resolveGithubPrForBranchOutcome(githubPrForBranchRead.interpret(reply))
        },
        async () => {
          const reply = await githubPrForBranchRead.request(
            contract.client ?? client,
            githubPrRequestParams(githubPrForBranchRead.operation.method, worktreeId, {
              branch: args.branch,
              linkedPRNumber: args.linkedPRNumber ?? null,
              fallbackPRNumber: args.fallbackPRNumber ?? null,
              ...(args.acceptMergedFallbackPR ? { acceptMergedFallbackPR: true } : {}),
              currentHeadOid: args.currentHeadOid ?? null,
              ...prForBranchIntentParams(args)
            }),
            contract.options
          )
          sourceMismatch =
            !reply.ok &&
            ['runtime_source_mismatch', 'runtime_source_unverifiable'].includes(reply.error.code)
          return githubOperationResponse(reply)
        }
      )
      if (adopt && sourceMismatch && contract.routeCurrent()) {
        return observe(false, true)
      }
      const result: GitHubPrForBranchRead = read.ok ? { ok: true, ...read.result } : read
      if (!contract.current()) {
        if (adopt && !contract.complete && contract.routeCurrent()) {
          return observe(false)
        }
        return { ok: false, error: GITHUB_CONNECTION_CHANGED }
      }
      if (result.ok && result.result && contract.complete) {
        return {
          ...result,
          result: acceptPRCheckObservation(result.result, null, {
            scope: contract.scope!,
            complete: true,
            current: contract.current()
          })!
        }
      }
      return result
    } finally {
      contract.retire()
    }
  }
}

export async function fetchWorkItemDetails(
  client: RpcClient,
  worktreeId: string,
  args: { prNumber: number; prRepo?: GitHubPrRepoSlug | null; refresh?: boolean }
): Promise<GitHubPrReadOutcome<GitHubWorkItemDetails | null>> {
  const params = githubPrRequestParams(githubPrWorkItemDetailsRead.operation.method, worktreeId, {
    number: args.prNumber,
    type: 'pr'
  })
  const outcome = await settleGithubPrRead(githubPrWorkItemDetailsRead, () =>
    args.prRepo
      ? withGitHubTargetOperation({
          client,
          params: { repo: mobileRepoSelectorFromWorktreeId(worktreeId) },
          ownerRepo: args.prRepo,
          read: true,
          canonical: args.refresh === true,
          send: (selected, exact, options) =>
            githubPrWorkItemDetailsRead.request(selected, { ...params, ...exact }, options)
        })
      : githubPrWorkItemDetailsRead.request(client, params)
  )
  if (outcome.ok && args.prRepo) {
    try {
      return {
        ok: true,
        result: requireGitHubWorkItemTargetDetails(outcome.result, {
          repository: args.prRepo,
          type: 'pr',
          number: args.prNumber
        })
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : unableToLoadPrDetailsMessage()
      }
    }
  }
  return outcome
}

export function fetchPRChecks(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    headSha?: string | null
    prRepo?: GitHubPrRepoSlug | null
    // An action's read: past gh's response cache, joining no host read begun before it.
    refresh?: boolean
    // The screen's own timer: the host may answer from its last read at its PR auto-refresh cadence.
    background?: boolean
  }
): Promise<GitHubPrReadOutcome<PRCheckDetail[]>> {
  return settleGithubPrRead(githubPrChecksRead, () =>
    githubPrChecksRead.request(
      client,
      githubPrRequestParams(
        githubPrChecksRead.operation.method,
        worktreeId,
        {
          prNumber: args.prNumber,
          // Only an action's read may start the host's stopped WSL distro (E9); passive loads never do.
          ...(args.refresh ? { noCache: true, userRefresh: true, wakeWslDistro: true } : {}),
          ...(args.background && !args.refresh ? { reason: 'swr' } : {})
        },
        { prRepo: args.prRepo, headSha: args.headSha }
      )
    )
  )
}

export function fetchPRCheckDetails(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    checkRunId?: number
    workflowRunId?: number
    checkName?: string
    url?: string | null
    prRepo?: GitHubPrRepoSlug | null
    // Only a user's tap or action may start the host's stopped WSL distro (E9); prefetches never do.
    wakeWslDistro?: boolean
  }
): Promise<GitHubPrReadOutcome<PRCheckRunDetails | null>> {
  return settleGithubPrRead(githubPrCheckDetailsRead, () =>
    githubPrCheckDetailsRead.request(
      client,
      githubPrRequestParams(
        githubPrCheckDetailsRead.operation.method,
        worktreeId,
        {
          ...(args.checkRunId !== undefined ? { checkRunId: args.checkRunId } : {}),
          ...(args.workflowRunId !== undefined ? { workflowRunId: args.workflowRunId } : {}),
          ...(args.checkName !== undefined ? { checkName: args.checkName } : {}),
          ...(args.url !== undefined ? { url: args.url } : {}),
          ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
        },
        { prRepo: args.prRepo }
      )
    )
  )
}

export function fetchAssignableUsers(
  client: RpcClient,
  worktreeId: string,
  prRepo: GitHubOwnerRepo | null
): Promise<GitHubPrReadOutcome<GitHubAssignableUser[]>> {
  return settleGithubPrRead(githubPrAssignableUsersRead, () => {
    if (!prRepo) {
      throw new Error('Unable to identify this pull request. Open it again.')
    }
    const params = githubPrRequestParams(
      githubPrAssignableUsersRead.operation.method,
      worktreeId,
      {}
    )
    return withGitHubTargetOperation({
      client,
      params,
      ownerRepo: prRepo,
      send: (selected, exact, options) =>
        githubPrAssignableUsersRead.request(selected, { ...params, ...exact }, options)
    })
  })
}
