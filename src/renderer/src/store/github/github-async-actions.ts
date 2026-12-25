import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import { createProjectActions } from './projects/project-actions'
import { createProjectRowActions } from './projects/project-row-actions'
import { createWorkItemCountActions } from './work-items/work-item-count-actions'
import { createWorkItemAggregateActions } from './work-items/work-item-aggregate-actions'
import { createPullRequestActions } from './pull-requests/pull-request-actions'
import { createIssueActions } from './issues/issue-actions'
import { createCheckActions } from './checks/check-actions'
import { createCommentFetchActions } from './comments/comment-fetch-actions'
import { createCommentMutationActions } from './comments/comment-mutation-actions'
import { createConversationCommentActions } from './comments/conversation-comment-actions'
import { createReviewThreadActions } from './review-threads/review-thread-actions'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

// Promise-only GitHub actions; github.ts loads this chunk on first call instead of at boot.
export function createGitHubAsyncActions(set: Set, get: Get) {
  return {
    ...createProjectActions(set, get),
    ...createProjectRowActions(set, get),
    ...createWorkItemAggregateActions(get),
    ...createWorkItemCountActions(get),
    ...createPullRequestActions(set, get),
    ...createIssueActions(set, get),
    ...createCheckActions(set, get),
    ...createCommentFetchActions(set, get),
    ...createCommentMutationActions(set, get),
    ...createConversationCommentActions(set, get),
    ...createReviewThreadActions(set, get)
  }
}
