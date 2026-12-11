import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import { createProjectActions } from './projects/project-actions'
import { createProjectRowActions } from './projects/project-row-actions'
import { createWorkItemCountActions } from './work-items/work-item-count-actions'
import { createWorkItemAggregateActions } from './work-items/work-item-aggregate-actions'
import { createIssueActions } from './issues/issue-actions'
import { createCheckActions } from './checks/check-actions'
import { createCommentFetchActions } from './comments/comment-fetch-actions'
import { createCommentMutationActions } from './comments/comment-mutation-actions'
import { createConversationCommentActions } from './comments/conversation-comment-actions'
import { createReviewThreadActions } from './review-threads/review-thread-actions'

type GitHubSet = Parameters<StateCreator<AppState>>[0]
type GitHubGet = Parameters<StateCreator<AppState>>[1]

export function createGitHubLazyActionsImpl(set: GitHubSet, get: GitHubGet) {
  return {
    ...createProjectActions(set, get),
    ...createProjectRowActions(set, get),
    ...createWorkItemAggregateActions(get),
    ...createWorkItemCountActions(get),
    ...createIssueActions(set, get),
    ...createCheckActions(set, get),
    ...createCommentFetchActions(set, get),
    ...createCommentMutationActions(set, get),
    ...createConversationCommentActions(set, get),
    ...createReviewThreadActions(set, get)
  }
}

export type GitHubLazyActionsImpl = ReturnType<typeof createGitHubLazyActionsImpl>
