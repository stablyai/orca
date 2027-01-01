import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from './use-project-board'
import { Inbox } from 'lucide-react-native'

import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { clearMobileTasksSearch } from '../screen/mobile-tasks-search-control'
import { TaskErrorBanner } from '../screen/task-error-banner'
import { GitHubProjectRows } from './github-project-rows'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'

export function renderMobileTasksGitHubProjectList(
  model: ConnectionPresentationModel & ProjectBoard,
  openCard: (row: GitHubProjectRow) => void,
  bottomBarHeight: number
) {
  const {
    t,
    activeGitHubProject,
    githubProjectError,
    githubProjectLoading,
    githubProjectRefreshing,
    githubProjectRepoSlugReady,
    githubProjectTable,
    hasSearch,
    refreshGitHubProject,
    setShowGitHubProjectPicker,
    taskUiReady,
    visibleGitHubProjectRows
  } = model
  // A refresh runs over the table it refreshes, and a drop leaves it up.
  const keepsTable = githubProjectTable !== null && (githubProjectRefreshing || !taskUiReady)
  const browse = {
    label: t('tasks.githubProjectList.browseProjects', 'Browse projects'),
    disabled: !taskUiReady,
    onPress: () => setShowGitHubProjectPicker(true)
  }
  return (githubProjectLoading || !taskUiReady) && !keepsTable ? (
    <MobileStateView
      loading
      title={t('tasks.githubProjectList.loading', 'Loading project…')}
      bottomInset={bottomBarHeight}
    />
  ) : !activeGitHubProject ? (
    githubProjectError ? (
      <MobileLoadErrorState
        error={githubProjectError}
        onRetry={() => void refreshGitHubProject()}
        secondaryAction={browse}
        bottomInset={bottomBarHeight}
      />
    ) : (
      <MobileStateView
        icon={Inbox}
        title={t('tasks.githubProjectList.chooseProject', 'Choose a GitHub project')}
        action={browse}
        bottomInset={bottomBarHeight}
      />
    )
  ) : githubProjectError && visibleGitHubProjectRows.length === 0 ? (
    <MobileLoadErrorState
      error={githubProjectError}
      onRetry={() => void refreshGitHubProject()}
      bottomInset={bottomBarHeight}
    />
  ) : githubProjectTable && !githubProjectRepoSlugReady && !keepsTable ? (
    <MobileStateView
      loading
      title={t('tasks.githubProjectList.loading', 'Loading project…')}
      bottomInset={bottomBarHeight}
    />
  ) : (!githubProjectTable || visibleGitHubProjectRows.length === 0) && hasSearch ? (
    <MobileNoMatchState
      message={t('tasks.githubProjectList.noMatches', 'No project items match.')}
      onClear={() => clearMobileTasksSearch(model)}
      bottomInset={bottomBarHeight}
    />
  ) : !githubProjectTable || visibleGitHubProjectRows.length === 0 ? (
    <MobileStateView
      icon={Inbox}
      title={t('tasks.githubProjectList.noItems', 'No project items')}
      bottomInset={bottomBarHeight}
    />
  ) : (
    <>
      {githubProjectError ? (
        <TaskErrorBanner
          error={githubProjectError}
          onRetry={taskUiReady ? () => void refreshGitHubProject() : undefined}
        />
      ) : null}
      <GitHubProjectRows model={model} openCard={openCard} bottomBarHeight={bottomBarHeight} />
    </>
  )
}
