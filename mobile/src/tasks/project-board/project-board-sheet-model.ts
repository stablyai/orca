import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from './use-project-board'

/** What the board's list and pickers read: the board's owner, and these fields of the Tasks screen. */
export type ProjectBoardSheetModel = ProjectBoard &
  Pick<ConnectionPresentationModel, 'colors' | 'styles' | 't' | 'taskUiReady'>
