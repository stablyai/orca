import type { ItemDetailMetadataEffectsModel } from '../item-detail/use-mobile-tasks-item-detail-metadata-effects'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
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
  ItemDetailMetadataEffectsModel & ProjectBoard & OpenProjectRow,
  | 'activeGitHubProjectHost'
  | 'beginFileLoad'
  | 'captureTaskListRefresh'
  | 'claimPublication'
  | 'clearItemFailure'
  | 'client'
  | 'clientRef'
  | 'expandedPrFilePath'
  | 'findProjectRowRepo'
  | 'githubMode'
  | 'githubProjectTable'
  | 'hostId'
  | 'invalidateTaskStreams'
  | 'isProjectRowOpen'
  | 'itemReplyDrafts'
  | 'patchOpenProjectRowDetail'
  | 'prFileCommentDrafts'
  | 'prFileContents'
  | 'projectRowDetail'
  | 'projectRowDetailError'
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
  // A comment still being posted, also from before the screen was left, blocks these too.
  const withPost = { ...model, ...itemAndComments }
  const threads = useMobileTasksProjectThreadReplyActions(withPost)
  const metadata = useMobileTasksProjectMetadataActions(withPost)
  const reviewsAndChecks = useMobileTasksProjectReviewCheckActions(withPost)
  const filesAndMerge = useMobileTasksProjectFileMergeActions(withPost)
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

/** Not for the sheets: loading the choices, the busy mark and the draft reset. */
type NotForSheets =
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

export type ProjectRowEditors = Omit<ReturnType<typeof useProjectRowEditors>, NotForSheets>
