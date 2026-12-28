import type { ProjectDetailLoadingModel } from './use-mobile-tasks-project-detail-loading'
import { useMobileTasksProjectFileMergeActions } from './use-mobile-tasks-project-file-merge-actions'
import { useMobileTasksProjectItemCommentActions } from './use-mobile-tasks-project-item-comment-actions'
import { useMobileTasksProjectMetadataActions } from './use-mobile-tasks-project-metadata-actions'
import { useMobileTasksProjectMetadataLoading } from './use-mobile-tasks-project-metadata-loading'
import { useMobileTasksProjectReviewCheckActions } from './use-mobile-tasks-project-review-check-actions'
import { useMobileTasksProjectThreadReplyActions } from './use-mobile-tasks-project-thread-reply-actions'
import type { ProjectRowEditorState } from './use-project-row-editor-state'
import { useProjectRowProjection, type ProjectRowProjection } from './use-project-row-projection'

/** What editing a board row takes from the Tasks screen; nothing else of the screen reaches it. */
export type ProjectRowEditorsScreen = Pick<
  ProjectDetailLoadingModel,
  | 'activeGitHubProjectHost'
  | 'beginFileLoad'
  | 'captureTaskListRefresh'
  | 'claimPublication'
  | 'client'
  | 'clientRef'
  | 'expandedPrFilePath'
  | 'findProjectRowRepo'
  | 'githubMode'
  | 'githubProjectTable'
  | 'invalidateTaskStreams'
  | 'isProjectRowOpen'
  | 'itemReplyDrafts'
  | 'patchOpenProjectRowDetail'
  | 'prFileCommentDrafts'
  | 'prFileContents'
  | 'projectRowDetail'
  | 'projectRowItem'
  | 'refreshTaskStreams'
  | 'reportProjectRowError'
  | 'setExpandedPrFilePath'
  | 'setGithubProjectTable'
  | 'setItemReplyDrafts'
  | 'setPrFileCommentDrafts'
  | 'setPrFileContents'
  | 'setProjectRowDetailError'
  | 'setProjectRowDetailRefreshSeq'
  | 'setProjectRowItem'
  | 'tasksSupported'
  | 'tasksView'
>

export type ProjectRowEditorsModel = ProjectRowEditorsScreen &
  ProjectRowEditorState &
  ProjectRowProjection

/** Owns editing the open board row: its drafts, the choices to pick from, and every change it sends. */
export function useProjectRowEditors(
  screen: ProjectRowEditorsScreen,
  state: ProjectRowEditorState
) {
  const projection = useProjectRowProjection({ ...screen, ...state })
  const model = { ...screen, ...state, ...projection }
  useMobileTasksProjectMetadataLoading(model)
  const itemAndComments = useMobileTasksProjectItemCommentActions(model)
  const threads = useMobileTasksProjectThreadReplyActions(model)
  const metadata = useMobileTasksProjectMetadataActions(model)
  const reviewsAndChecks = useMobileTasksProjectReviewCheckActions(model)
  const filesAndMerge = useMobileTasksProjectFileMergeActions(model)
  return {
    ...state,
    ...projection,
    ...itemAndComments,
    ...threads,
    ...metadata,
    ...reviewsAndChecks,
    ...filesAndMerge
  }
}

/** What only this owner uses: loading the choices, the busy mark and the draft reset. */
type OwnerOnly =
  | 'projectIssueTypeRepository'
  | 'projectMetadataRepository'
  | 'projectMetadataSeedLogins'
  | 'resetProjectRowDrafts'
  | 'setProjectAssignableUsers'
  | 'setProjectAssignableUsersError'
  | 'setProjectAssignableUsersLoading'
  | 'setProjectAvailableLabels'
  | 'setProjectIssueTypes'
  | 'setProjectIssueTypesError'
  | 'setProjectIssueTypesLoading'
  | 'setProjectLabelsError'
  | 'setProjectLabelsLoading'
  | 'setProjectMutating'

export type ProjectRowEditors = Omit<ReturnType<typeof useProjectRowEditors>, OwnerOnly>
