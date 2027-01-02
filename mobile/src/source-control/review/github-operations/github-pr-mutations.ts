import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '#shared/git/commands/git-write-rpc-timeout'
import type { GitHubPRMergeMethod } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubDescriptionEdit } from '#shared/work-items/issue-mutation-types'
import {
  githubPrAutoMergeSet,
  githubPrBodySet,
  githubPrChecksRerun,
  githubPrIssueCommentAdd,
  githubPrIssueCommentDelete,
  githubPrIssueCommentEdit,
  githubPrMergeRun,
  githubPrReviewCommentReplyAdd,
  githubPrReviewersRemove,
  githubPrReviewersRequest,
  githubPrReviewThreadResolve,
  githubPrStateSet,
  githubPrTitleSet
} from './github-pr-mutation-operations'
import {
  settleGithubPrConfirmation,
  settleGithubPrMutation,
  type GitHubPrMutationOutcome
} from './github-pr-mutation-outcome'
import {
  githubPrRepoSlugParam,
  githubPrRequestParams,
  type GitHubPrRepoSlug
} from './github-pr-repo-slug'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { translate } from '../../../i18n/mobile-i18n'

export function fetchMergePR(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    method?: GitHubPRMergeMethod
    prRepo?: GitHubPrRepoSlug | null
    expectedHeadSha?: string | null
    expectedBaseRefName?: string | null
  }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = { prNumber: args.prNumber }
  if (args.method) {
    params.method = args.method
  }
  if (args.expectedHeadSha) {
    params.expectedHeadSha = args.expectedHeadSha
  }
  if (args.expectedBaseRefName) {
    params.expectedBaseRefName = args.expectedBaseRefName
  }
  return settleGithubPrMutation(githubPrMergeRun, () =>
    githubPrMergeRun.request(
      client,
      githubPrRequestParams(githubPrMergeRun.operation.method, worktreeId, params, {
        prRepo: args.prRepo
      }),
      { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
    )
  )
}

export function fetchUpdatePRTitle(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { prNumber: number; title: string; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = { prNumber: args.prNumber, title: args.title }
  return settleGithubPrConfirmation(
    githubPrTitleSet,
    () =>
      githubPrTitleSet.request(
        client,
        githubPrRequestParams(githubPrTitleSet.operation.method, worktreeId, params, {
          prRepo: args.prRepo
        })
      ),
    translate('session.githubPrMutations.titleUpdateFailed', 'Failed to update title.')
  )
}

export function fetchUpdatePRBody(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    updates: { body: string } & GitHubDescriptionEdit
    prRepo?: GitHubPrRepoSlug | null
  }
): Promise<GitHubPrMutationOutcome> {
  const params = { prNumber: args.prNumber, updates: args.updates }
  const method = githubPrBodySet.operation.method
  return settleGithubPrMutation(githubPrBodySet, () =>
    githubPrBodySet.request(
      client,
      githubPrRequestParams(method, worktreeId, params, { prRepo: args.prRepo })
    )
  )
}

export function fetchSetPRAutoMerge(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    enabled: boolean
    method?: GitHubPRMergeMethod
    prRepo?: GitHubPrRepoSlug | null
  }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = { prNumber: args.prNumber, enabled: args.enabled }
  if (args.method) {
    params.method = args.method
  }
  return settleGithubPrMutation(githubPrAutoMergeSet, () =>
    githubPrAutoMergeSet.request(
      client,
      githubPrRequestParams(githubPrAutoMergeSet.operation.method, worktreeId, params, {
        prRepo: args.prRepo
      })
    )
  )
}

export function fetchUpdatePRState(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { prNumber: number; state: 'open' | 'closed'; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrMutation(githubPrStateSet, () =>
    githubPrStateSet.request(
      client,
      githubPrRequestParams(
        githubPrStateSet.operation.method,
        worktreeId,
        { prNumber: args.prNumber, updates: { state: args.state } },
        { prRepo: args.prRepo }
      )
    )
  )
}

export function fetchRequestPRReviewers(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { prNumber: number; reviewers: string[]; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrMutation(githubPrReviewersRequest, () =>
    githubPrReviewersRequest.request(
      client,
      githubPrRequestParams(
        githubPrReviewersRequest.operation.method,
        worktreeId,
        { prNumber: args.prNumber, reviewers: args.reviewers },
        { prRepo: args.prRepo }
      )
    )
  )
}

export function fetchRemovePRReviewers(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { prNumber: number; reviewers: string[]; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrMutation(githubPrReviewersRemove, () =>
    githubPrReviewersRemove.request(
      client,
      githubPrRequestParams(
        githubPrReviewersRemove.operation.method,
        worktreeId,
        { prNumber: args.prNumber, reviewers: args.reviewers },
        { prRepo: args.prRepo }
      )
    )
  )
}

export function fetchRerunPRChecks(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    headSha?: string | null
    expectedHeadSha?: string | null
    failedOnly?: boolean
    prRepo?: GitHubPrRepoSlug | null
  }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = { prNumber: args.prNumber }
  if (args.failedOnly !== undefined) {
    params.failedOnly = args.failedOnly
  }
  if (args.headSha) {
    params.headSha = args.headSha
  }
  if (args.expectedHeadSha) {
    params.expectedHeadSha = args.expectedHeadSha
  }
  return settleGithubPrMutation(githubPrChecksRerun, () =>
    githubPrChecksRerun.request(
      client,
      githubPrRequestParams(githubPrChecksRerun.operation.method, worktreeId, params, {
        prRepo: args.prRepo
      })
    )
  )
}

export function fetchAddPRReviewCommentReply(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    prNumber: number
    commentId: number
    body: string
    threadId?: string
    path?: string
    line?: number
    prRepo?: GitHubPrRepoSlug | null
  }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = {
    prNumber: args.prNumber,
    commentId: args.commentId,
    body: args.body
  }
  if (args.threadId) {
    params.threadId = args.threadId
  }
  if (args.path) {
    params.path = args.path
  }
  if (typeof args.line === 'number') {
    params.line = args.line
  }
  return settleGithubPrMutation(githubPrReviewCommentReplyAdd, () =>
    githubPrReviewCommentReplyAdd.request(
      client,
      githubPrRequestParams(githubPrReviewCommentReplyAdd.operation.method, worktreeId, params, {
        prRepo: args.prRepo
      })
    )
  )
}

export function fetchAddIssueComment(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { prNumber: number; body: string; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  const params: Record<string, unknown> = {
    number: args.prNumber,
    body: args.body,
    type: 'pr'
  }
  return settleGithubPrMutation(githubPrIssueCommentAdd, () =>
    githubPrIssueCommentAdd.request(
      client,
      githubPrRequestParams(githubPrIssueCommentAdd.operation.method, worktreeId, params, {
        prRepo: args.prRepo
      })
    )
  )
}

// Thread resolution returns boolean confirmation; do not apply status-envelope void-success semantics.
export function fetchResolveReviewThread(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: { threadId: string; resolve: boolean; prRepo?: GitHubPrRepoSlug | null }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrConfirmation(
    githubPrReviewThreadResolve,
    () =>
      githubPrReviewThreadResolve.request(
        client,
        githubPrRequestParams(
          githubPrReviewThreadResolve.operation.method,
          worktreeId,
          { threadId: args.threadId, resolve: args.resolve },
          { prRepo: args.prRepo }
        )
      ),
    translate(
      'session.githubPrMutations.reviewThreadUpdateFailed',
      'Failed to update review thread.'
    )
  )
}

// Issue comment edits use owner/repo/commentId rather than worktree-scoped params.
export function fetchUpdateIssueComment(
  client: UnvalidatedRpcRequestPort,
  args: { owner: string; repo: string; host?: string; commentId: number; body: string }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrMutation(githubPrIssueCommentEdit, () =>
    githubPrIssueCommentEdit.request(client, {
      ...githubPrRepoSlugParam(args),
      commentId: args.commentId,
      body: args.body
    })
  )
}

export function fetchDeleteIssueComment(
  client: UnvalidatedRpcRequestPort,
  args: { owner: string; repo: string; host?: string; commentId: number }
): Promise<GitHubPrMutationOutcome> {
  return settleGithubPrMutation(githubPrIssueCommentDelete, () =>
    githubPrIssueCommentDelete.request(client, {
      ...githubPrRepoSlugParam(args),
      commentId: args.commentId
    })
  )
}
