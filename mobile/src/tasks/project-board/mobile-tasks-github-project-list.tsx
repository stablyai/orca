import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from './use-project-board'
import { Inbox } from 'lucide-react-native'

import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { clearMobileTasksSearch } from '../screen/mobile-tasks-search-control'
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
  // A refresh runs over the table it refreshes.
  const keepsTable = githubProjectRefreshing && githubProjectTable !== null
  const browse = {
    label: t('tasks.githubProjectList.browseProjects', 'Browse projects'),
    disabled: !taskUiReady,
    onPress: () => setShowGitHubProjectPicker(true)
  }
  return githubProjectLoading && !keepsTable ? (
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
  ) : githubProjectError ? (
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
    <GitHubProjectRows model={model} openCard={openCard} bottomBarHeight={bottomBarHeight} />
  )
}
