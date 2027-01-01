import * as z from 'zod'
import { GITLAB_MERGE_RPC_TIMEOUT_MS } from '#shared/gitlab/gitlab-merge-rpc-timeout'
import type { GitLabMRUpdate, GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import { translate } from '../../../i18n/mobile-i18n'
import { lostWriteText } from '../../../query/offline-refusal'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { mobileRepoSelectorFromWorktreeId } from '../creation/mobile-hosted-review-service'
import { prText } from '../github-operations/github-pr-entity-reply-schema'
import type { GitHubPrMutationOutcome } from '../github-operations/github-pr-mutation-outcome'
import {
  createdCommentSchema,
  mergeRefusalMessage
} from '../github-operations/github-pr-mutation-reply-schema'

const gitlabOkOrErrorSchema = z.union([
  z
    .looseObject({ ok: z.literal(true), comment: createdCommentSchema })
    .transform((r) => ({ ok: true as const, commentId: r.comment?.id })),
  z.looseObject({ ok: z.literal(false), error: prText('error') }).transform((r) => ({
    ok: false as const,
    error:
      mergeRefusalMessage(r) ??
      r.error ??
      translate('sourceControl.reviewErrors.requestFailed', 'Request failed'),
    bodyNotSent: r.bodyNotSent === true
  }))
])

const gitlabMergeMrWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-merge',
    method: 'gitlab.mergeMR',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabUpdateMrStateWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-update-state',
    method: 'gitlab.updateMRState',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabUpdateMrWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-update',
    method: 'gitlab.updateMR',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabAddMrCommentWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-add-comment',
    method: 'gitlab.addMRComment',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabResolveDiscussionWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-resolve-discussion',
    method: 'gitlab.resolveMRDiscussion',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabRetryJobWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-retry-job',
    method: 'gitlab.retryJob',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

const gitlabUpdateReviewersWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.mr-update-reviewers',
    method: 'gitlab.updateMRReviewers',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-ok-or-error', gitlabOkOrErrorSchema)
  })
)

async function settleMutation(
  method: string,
  interpret: (reply: RpcResponse) => GitHubPrMutationOutcome,
  send: () => Promise<RpcResponse>
): Promise<GitHubPrMutationOutcome> {
  const fallback = translate('session.githubPrRpc.requestFailed', 'Request failed: {{method}}', {
    method
  })
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    return {
      ok: false,
      error: lostWriteText(error) ?? (error instanceof Error ? error.message : fallback)
    }
  }
  try {
    return interpret(reply)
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

export function fetchMergeGitLabMR(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    iid: number
    method?: GitHubPRMergeMethod
    methodChosen?: boolean
    projectRef?: GitLabProjectRef | null
    expectedHeadSha?: string | null
  }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(gitlabMergeMrWrite.operation.method, gitlabMergeMrWrite.interpret, () =>
    gitlabMergeMrWrite.request(
      client,
      {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: args.iid,
        ...(args.method ? { method: args.method } : {}),
        ...(args.methodChosen ? { methodChosen: true } : {}),
        ...(args.projectRef ? { projectRef: args.projectRef } : {}),
        ...(args.expectedHeadSha ? { expectedHeadSha: args.expectedHeadSha } : {})
      },
      { timeoutMs: GITLAB_MERGE_RPC_TIMEOUT_MS }
    )
  )
}

export function fetchUpdateGitLabMRState(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { iid: number; state: 'open' | 'closed'; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(
    gitlabUpdateMrStateWrite.operation.method,
    gitlabUpdateMrStateWrite.interpret,
    () =>
      gitlabUpdateMrStateWrite.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: args.iid,
        state: args.state === 'open' ? 'opened' : 'closed',
        ...(args.projectRef ? { projectRef: args.projectRef } : {})
      })
  )
}

export function fetchUpdateGitLabMR(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { iid: number; updates: GitLabMRUpdate; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(gitlabUpdateMrWrite.operation.method, gitlabUpdateMrWrite.interpret, () =>
    gitlabUpdateMrWrite.request(client, {
      repo: mobileRepoSelectorFromWorktreeId(worktreeId),
      iid: args.iid,
      updates: args.updates,
      ...(args.projectRef ? { projectRef: args.projectRef } : {})
    })
  )
}

export function fetchAddGitLabMRComment(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { iid: number; body: string; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(
    gitlabAddMrCommentWrite.operation.method,
    gitlabAddMrCommentWrite.interpret,
    () =>
      gitlabAddMrCommentWrite.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: args.iid,
        body: args.body,
        ...(args.projectRef ? { projectRef: args.projectRef } : {})
      })
  )
}

export function fetchResolveGitLabMRDiscussion(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    iid: number
    discussionId: string
    resolved: boolean
    projectRef?: GitLabProjectRef | null
  }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(
    gitlabResolveDiscussionWrite.operation.method,
    gitlabResolveDiscussionWrite.interpret,
    () =>
      gitlabResolveDiscussionWrite.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: args.iid,
        discussionId: args.discussionId,
        resolved: args.resolved,
        ...(args.projectRef ? { projectRef: args.projectRef } : {})
      })
  )
}

export function fetchRetryGitLabJob(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { jobId: number; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(gitlabRetryJobWrite.operation.method, gitlabRetryJobWrite.interpret, () =>
    gitlabRetryJobWrite.request(client, {
      repo: mobileRepoSelectorFromWorktreeId(worktreeId),
      jobId: args.jobId,
      ...(args.projectRef ? { projectRef: args.projectRef } : {})
    })
  )
}

export function fetchUpdateGitLabMRReviewers(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { iid: number; reviewerIds: number[]; projectRef?: GitLabProjectRef | null }
): Promise<GitHubPrMutationOutcome> {
  return settleMutation(
    gitlabUpdateReviewersWrite.operation.method,
    gitlabUpdateReviewersWrite.interpret,
    () =>
      gitlabUpdateReviewersWrite.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: args.iid,
        reviewerIds: args.reviewerIds,
        ...(args.projectRef ? { projectRef: args.projectRef } : {})
      })
  )
}
