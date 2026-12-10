import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
  GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE
} from '../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type {
  GitHubPRReviewDraftComment,
  GitHubPRReviewEvent,
  GitHubPRReviewSubmitResult
} from '../../../../shared/github/comments/comment-types'
import { notifyWorkItemDetailsMutation } from './github-work-item-comment-mutations'
import { emitGitHubWorkItemDetailsCacheMutation } from '@/lib/work-items/github/github-work-item-details-cache-events'

/** Submits the review, with its pending line comments, on the host that owns the repo. */
export async function submitPRReviewForRepo(args: {
  repoId?: string
  repoPath: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  commitId: string
  event: GitHubPRReviewEvent
  body: string
  comments: GitHubPRReviewDraftComment[]
}): Promise<GitHubPRReviewSubmitResult> {
  const runtimeHost = getGitHubSourceRuntimeHost(args.sourceContext)
  if (runtimeHost) {
    await assertRuntimeEnvironmentCapability(
      runtimeHost.environmentId,
      GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
      GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE
    )
    return callRuntimeRpc<GitHubPRReviewSubmitResult>(
      { kind: 'environment', environmentId: runtimeHost.environmentId },
      'github.submitPRReview',
      {
        repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId),
        prNumber: args.prNumber,
        prRepo: args.prRepo ?? null,
        commitId: args.commitId,
        event: args.event,
        body: args.body,
        comments: args.comments
      },
      { timeoutMs: 60_000 }
    ).then((result) => {
      if (result.ok) {
        notifyWorkItemDetailsMutation(
          {
            repoPath: args.repoPath,
            repoId: args.repoId,
            sourceContext: args.sourceContext,
            type: 'pr',
            number: args.prNumber
          },
          { local: false }
        )
      }
      return invalidateDetailsAfterSubmit(args, result)
    })
  }
  const result = await window.api.gh.submitPRReview({
    repoPath: args.repoPath,
    repoId: args.repoId,
    sourceContext: args.sourceContext,
    prNumber: args.prNumber,
    prRepo: args.prRepo ?? null,
    commitId: args.commitId,
    event: args.event,
    body: args.body,
    comments: args.comments
  })
  return invalidateDetailsAfterSubmit(args, result)
}

// Why: the page may unmount mid-submit, and main's mutation broadcast skips this renderer, so drop cached details here.
function invalidateDetailsAfterSubmit(
  args: Parameters<typeof submitPRReviewForRepo>[0],
  result: GitHubPRReviewSubmitResult
): GitHubPRReviewSubmitResult {
  if (result.ok) {
    emitGitHubWorkItemDetailsCacheMutation({
      repoPath: args.repoPath,
      repoId: args.repoId,
      sourceContext: args.sourceContext,
      type: 'pr',
      number: args.prNumber
    })
  }
  return result
}
