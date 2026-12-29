import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from './use-project-board'

/** What the board's list and pickers read. */
export type ProjectBoardSheetModel = ConnectionPresentationModel & ProjectBoard
