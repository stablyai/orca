import { useMemo } from 'react'
import type { ListAndDetailEffectsModel } from '../task-list/use-mobile-tasks-list-and-detail-effects'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
import { useMobileTasksProjectItemCommentActions } from './use-mobile-tasks-project-item-comment-actions'
import { useMobileTasksProjectMergeActions } from './use-mobile-tasks-project-merge-actions'
import type { ProjectRowEditorState } from './use-project-row-editor-state'

/** What editing a board row takes from the Tasks screen; nothing else of the screen reaches it. */
type ProjectRowEditorsScreen = Pick<
  ListAndDetailEffectsModel & ProjectBoard & OpenProjectRow,
  | 'activeGitHubProjectHost'
  | 'captureTaskListRefresh'
  | 'clearItemFailure'
  | 'client'
  | 'clientRef'
  | 'findProjectRowRepo'
  | 'githubMode'
  | 'hostId'
  | 'invalidateTaskStreams'
  | 'isProjectRowOpen'
  | 'projectRowItem'
  | 'refreshTaskStreams'
  | 'reportProjectRowError'
  | 'setGithubProjectTable'
  | 'setProjectRowDetailError'
  | 'setProjectRowItem'
  | 'tasksView'
>

export type ProjectRowEditorsModel = ProjectRowEditorsScreen & ProjectRowEditorState

/** Owns changing the open board row: one busy mark, and every change it sends. */
export function useProjectRowEditors(
  screen: ProjectRowEditorsScreen,
  state: ProjectRowEditorState
) {
  const { findProjectRowRepo, projectRowItem } = screen
  const projectRowHostedRepo = useMemo(
    () => (projectRowItem ? findProjectRowRepo(projectRowItem) : null),
    [findProjectRowRepo, projectRowItem]
  )
  const model = { ...screen, ...state }
  const itemAndComments = useMobileTasksProjectItemCommentActions(model)
  const merge = useMobileTasksProjectMergeActions(model)
  return { ...state, projectRowHostedRepo, ...itemAndComments, ...merge }
}

/** Not for the sheets: the busy mark. */
export type ProjectRowEditors = Omit<ReturnType<typeof useProjectRowEditors>, 'setProjectMutating'>
