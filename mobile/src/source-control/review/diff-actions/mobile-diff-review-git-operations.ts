import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { reviewGitMutationSchema } from '../diff-loading/diff-review-reply-schema'

// Single-file refusals surface host text.
export const reviewGitDiscard = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.review-discard',
    method: 'git.discard',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('review-git-mutation', reviewGitMutationSchema)
  })
)
