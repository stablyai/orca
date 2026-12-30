import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  githubPullRequestMergeSchema,
  gitlabMergeRequestMergeSchema,
  hostedIssueCreatedSchema,
  linearIssueCreatedSchema,
  taskItemMutationSchema
} from './task-item-state-reply-schema'

// Preserve lost mutation replies as transport rejections; a missing answer does not prove host failure.

// Writes share the ok/error envelope convention; refusal fallback copy stays with each caller.
const taskItemMutationReader = rpcResultVariant('task-item-mutation', taskItemMutationSchema)

export const githubIssueCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.create-issue',
    method: 'github.createIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('github-created-issue', hostedIssueCreatedSchema)
  })
)

export const gitlabIssueCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.create-issue',
    method: 'gitlab.createIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-created-issue', hostedIssueCreatedSchema)
  })
)

export const linearIssueCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'linear.create-issue',
    method: 'linear.createIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('linear-created-issue', linearIssueCreatedSchema)
  })
)

export const githubIssueUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.update-issue',
    method: 'github.updateIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: taskItemMutationReader
  })
)

export const githubPullRequestStateUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.update-pull-request-state',
    method: 'github.updatePRState',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: taskItemMutationReader
  })
)

export const gitlabIssueUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.update-issue',
    method: 'gitlab.updateIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: taskItemMutationReader
  })
)

export const gitlabMergeRequestStateUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.update-merge-request-state',
    method: 'gitlab.updateMRState',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: taskItemMutationReader
  })
)

export const linearIssueUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'linear.update-issue',
    method: 'linear.updateIssue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: taskItemMutationReader
  })
)

export const githubPullRequestMerge = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.merge-pull-request',
    method: 'github.mergePR',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('github-pull-request-merge', githubPullRequestMergeSchema)
  })
)

export const gitlabMergeRequestMerge = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitlab.merge-merge-request',
    method: 'gitlab.mergeMR',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitlab-merge-request-merge', gitlabMergeRequestMergeSchema)
  })
)
