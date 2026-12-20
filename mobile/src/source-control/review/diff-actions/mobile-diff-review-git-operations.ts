import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { reviewGitMutationSchema } from '../diff-loading/diff-review-reply-schema'
import type { GitMutationMethod } from '../diff-state/mobile-diff-review-screen-model'

// Single-file refusals surface host text.
function reviewGitMutation(
  name: string,
  method: GitMutationMethod | 'git.bulkStage' | 'git.bulkUnstage'
) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('review-git-mutation', reviewGitMutationSchema)
    })
  )
}

export const reviewGitStage = reviewGitMutation('git.review-stage', 'git.stage')
export const reviewGitUnstage = reviewGitMutation('git.review-unstage', 'git.unstage')
export const reviewGitBulkStage = reviewGitMutation('git.review-bulk-stage', 'git.bulkStage')
export const reviewGitBulkUnstage = reviewGitMutation('git.review-bulk-unstage', 'git.bulkUnstage')
export const reviewGitDiscard = reviewGitMutation('git.review-discard', 'git.discard')

export const MOBILE_DIFF_REVIEW_GIT_MUTATIONS = {
  'git.stage': reviewGitStage,
  'git.unstage': reviewGitUnstage,
  'git.discard': reviewGitDiscard
} as const satisfies Record<GitMutationMethod, unknown>
