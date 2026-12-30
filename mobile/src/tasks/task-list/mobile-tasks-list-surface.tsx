import type { ComponentProps } from 'react'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { OpenProjectRow } from '../project-board/use-open-project-row'
import type { ProjectBoard } from '../project-board/use-project-board'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { renderMobileTasksGitHubProjectList } from '../project-board/mobile-tasks-github-project-list'
import { renderMobileTasksLinearBoard } from '../providers/linear/mobile-tasks-linear-board'
import { MobileTasksList } from './MobileTasksList'
import { renderMobileTasksSupportState } from './mobile-tasks-list-state'

export function renderMobileTasksListSurface(
  model: ConnectionPresentationModel & ProjectBoard,
  openProjectRow: OpenProjectRow['setProjectRowItem'],
  colorScheme: MobileColorScheme,
  bottomBarHeight: number,
  list: ComponentProps<typeof MobileTasksList>['list']
) {
  // Kept rows are drawn as they were while a dropped connection comes back.
  if (!model.tasksSupported && !model.showsKeptRows) {
    return renderMobileTasksSupportState(model, bottomBarHeight)
  }
  if (model.tasksView !== 'board') {
    return <MobileTasksList model={model} bottomBarHeight={bottomBarHeight} list={list} />
  }
  return model.isGithubProjectSearch
    ? renderMobileTasksGitHubProjectList(model, openProjectRow, colorScheme, bottomBarHeight)
    : renderMobileTasksLinearBoard(model, bottomBarHeight)
}
