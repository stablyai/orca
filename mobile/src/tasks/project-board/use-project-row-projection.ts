import { useMemo } from 'react'
import {
  getGitHubReviewerSeedUsers,
  mergeGitHubAssignableUsers
} from '../item-detail/mobile-tasks-reviewer-linear'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import type { ProjectRowEditorState } from './use-project-row-editor-state'
import type { ProjectRowEditorsScreen } from './use-project-row-editors'

/** What the open row's editors work out from the row: its repositories and whom it can ask for a review. */
export function useProjectRowProjection(
  model: Pick<
    ProjectRowEditorsScreen,
    'findProjectRowRepo' | 'projectRowDetail' | 'projectRowItem'
  > &
    Pick<ProjectRowEditorState, 'projectAssignableUsers'>
) {
  const { findProjectRowRepo, projectAssignableUsers, projectRowDetail, projectRowItem } = model
  const projectIssueTypeRepository =
    projectRowItem?.itemType === 'ISSUE' ? projectRowItem.content.repository : null
  const projectMetadataRepository =
    projectRowItem && projectRowType(projectRowItem) ? projectRowItem.content.repository : null
  const projectRowHostedRepo = useMemo(
    () => (projectRowItem ? findProjectRowRepo(projectRowItem) : null),
    [findProjectRowRepo, projectRowItem]
  )
  const projectReviewerCandidates = useMemo(() => {
    if (
      !projectRowItem ||
      projectRowItem.itemType !== 'PULL_REQUEST' ||
      projectRowDetail?.provider !== 'github'
    ) {
      return []
    }
    const reviewerSeedUsers = getGitHubReviewerSeedUsers({
      reviewRequests: projectRowDetail.reviewRequests,
      latestReviews: projectRowDetail.latestReviews
    })
    return mergeGitHubAssignableUsers(projectAssignableUsers, reviewerSeedUsers)
  }, [projectAssignableUsers, projectRowDetail, projectRowItem])
  const projectSelectedReviewerLogins = useMemo(() => {
    if (projectRowDetail?.provider !== 'github') {
      return new Set<string>()
    }
    return new Set(
      projectRowDetail.reviewRequests
        .map((reviewer) => reviewer.login.trim().toLowerCase())
        .filter(Boolean)
    )
  }, [projectRowDetail])
  const projectMetadataSeedLogins = useMemo(() => {
    const logins = new Set<string>()
    for (const assignee of projectRowItem?.content.assignees ?? []) {
      const login = assignee.login.trim()
      if (login) {
        logins.add(login)
      }
    }
    for (const reviewer of projectRowDetail?.provider === 'github'
      ? getGitHubReviewerSeedUsers(projectRowDetail)
      : []) {
      const login = reviewer.login.trim()
      if (login) {
        logins.add(login)
      }
    }
    return [...logins].sort().join(',')
  }, [projectRowDetail, projectRowItem?.content.assignees])
  return {
    projectIssueTypeRepository,
    projectMetadataRepository,
    projectRowHostedRepo,
    projectReviewerCandidates,
    projectSelectedReviewerLogins,
    projectMetadataSeedLogins
  }
}

export type ProjectRowProjection = ReturnType<typeof useProjectRowProjection>
