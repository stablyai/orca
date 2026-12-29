import { useMemo } from 'react'
import type { ProjectProjectionModel } from '../project-board/use-mobile-tasks-project-projection'
import {
  getGitHubReviewerSeedUsers,
  mergeGitHubAssignableUsers
} from './mobile-tasks-reviewer-linear'

export function useMobileTasksItemReviewers(model: ProjectProjectionModel) {
  const { actionItem, detailPayload, itemAssignableUsers } = model
  const itemReviewerCandidates = useMemo(() => {
    if (!actionItem || actionItem.provider !== 'github' || actionItem.source.type !== 'pr') {
      return []
    }
    const reviewerSeedUsers = getGitHubReviewerSeedUsers({
      reviewRequests:
        detailPayload?.provider === 'github'
          ? detailPayload.reviewRequests
          : actionItem.source.reviewRequests,
      latestReviews:
        detailPayload?.provider === 'github'
          ? detailPayload.latestReviews
          : actionItem.source.latestReviews,
      author: actionItem.source.author
    })
    const authorLogin = actionItem.source.author?.trim().toLowerCase() ?? null
    return mergeGitHubAssignableUsers(itemAssignableUsers, reviewerSeedUsers).filter(
      (user) => user.login.trim().toLowerCase() !== authorLogin
    )
  }, [actionItem, detailPayload, itemAssignableUsers])
  const itemSelectedReviewerLogins = useMemo(() => {
    if (!actionItem || actionItem.provider !== 'github' || actionItem.source.type !== 'pr') {
      return new Set<string>()
    }
    const reviewRequests =
      detailPayload?.provider === 'github'
        ? detailPayload.reviewRequests
        : (actionItem.source.reviewRequests ?? [])
    return new Set(
      reviewRequests.map((reviewer) => reviewer.login.trim().toLowerCase()).filter(Boolean)
    )
  }, [actionItem, detailPayload])
  return { ...model, itemReviewerCandidates, itemSelectedReviewerLogins }
}

export type ItemReviewersModel = ReturnType<typeof useMobileTasksItemReviewers>
