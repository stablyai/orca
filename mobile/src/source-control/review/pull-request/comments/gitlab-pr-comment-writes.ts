import type { PRComment } from '../../../../../../src/shared/github/comments/comment-types'
import type { GitLabProjectRef } from '../../../../../../src/shared/gitlab/gitlab-types'
import { translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../../../transport/rpc/unvalidated-rpc-request-port'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import { gitlabMrCommentsToPrComments } from '../mobile-gitlab-mr-adapter'
import { gitlabProjectRefFromInput, type GitLabMrDetailsInput } from '../mobile-gitlab-mr-queries'
import {
  fetchAddGitLabMRComment,
  fetchGitLabMRDetails,
  fetchResolveGitLabMRDiscussion
} from '../mobile-gitlab-mr-rpc'
import type { PrCommentWrite } from './pr-comment-writes'

export function sendGitLabCommentWrite(
  client: UnvalidatedRpcRequestPort,
  args: {
    worktreeId: string
    iid: number
    projectRef: GitLabProjectRef | null
    write: PrCommentWrite
  }
): Promise<GitHubPrMutationOutcome> {
  const { worktreeId, iid, projectRef, write } = args
  switch (write.kind) {
    case 'root':
      return fetchAddGitLabMRComment(client, worktreeId, {
        iid: write.params.prNumber || iid,
        body: write.params.body,
        projectRef
      })
    case 'resolve':
      return fetchResolveGitLabMRDiscussion(client, worktreeId, {
        iid,
        discussionId: write.params.threadId,
        resolved: write.params.resolve,
        projectRef
      })
    default:
      return Promise.resolve({
        ok: false,
        error: translate(
          'pullRequest.gitlabActions.commentActionUnsupported',
          'This comment action is not supported on GitLab merge requests.'
        )
      })
  }
}

export async function readGitLabMrComments(
  client: RpcClient,
  worktreeId: string,
  input: GitLabMrDetailsInput
): Promise<PRComment[] | null> {
  const outcome = await fetchGitLabMRDetails(client, worktreeId, {
    iid: input.iid,
    projectRef: gitlabProjectRefFromInput(input),
    includeReviewDetails: false
  })
  return outcome.ok && outcome.result ? gitlabMrCommentsToPrComments(outcome.result.comments) : null
}
