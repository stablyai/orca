import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { OpenProjectRow } from '../project-board/use-open-project-row'
import type { ProjectBoard } from '../project-board/use-project-board'
import { renderMobileTasksGitHubProjectList } from '../project-board/mobile-tasks-github-project-list'
import { renderMobileTasksLinearBoard } from '../providers/linear/mobile-tasks-linear-board'
import type { WorkspaceCreation } from '../workspace-creation/use-workspace-creation'
import { MobileTasksList } from './MobileTasksList'
import { renderMobileTasksSupportState } from './mobile-tasks-list-state'
import type { TaskTabLists } from './use-task-list-place'

export function renderMobileTasksListSurface(
  model: ConnectionPresentationModel & ProjectBoard,
  openProjectCard: OpenProjectRow['setProjectRowItem'],
  bottomBarHeight: number,
  tabLists: TaskTabLists,
  openWorkspaceCreate: WorkspaceCreation['openWorkspaceCreate']
) {
  // Kept rows are drawn as they were while a dropped connection comes back.
  if (!model.tasksSupported && !model.showsKeptRows) {
    return renderMobileTasksSupportState(model, bottomBarHeight)
  }
  if (model.tasksView !== 'board') {
    return (
      <MobileTasksList
        model={model}
        bottomBarHeight={bottomBarHeight}
        tabLists={tabLists}
        openWorkspaceCreate={openWorkspaceCreate}
      />
    )
  }
  return model.isGithubProjectSearch
    ? renderMobileTasksGitHubProjectList(model, openProjectCard, bottomBarHeight)
    : renderMobileTasksLinearBoard(model, bottomBarHeight)
}
