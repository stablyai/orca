import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { FlatList } from 'react-native'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { View } from '../../ui/primitives'
import { Spinner } from '../../ui/components/Progress'
import { openExternalLink } from '../../platform/external-links/external-link'
import { ignoreKeptRowPress, renderMobileTasksListState } from './mobile-tasks-list-state'
import { MobileTaskListHeader, MobileTaskRow } from './mobile-task-row'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'

// Names what the list holds, since the controls that chose it sit in the filter sheet.
function listHeading(model: ConnectionPresentationModel): string {
  const { t } = model
  if (model.hasSearch) {
    return t('tasks.providerItemList.results', 'Results')
  }
  if (model.provider === 'github') {
    switch (model.githubPreset) {
      case 'my-issues':
        return t('tasks.providerItemList.assignedToYou', 'Assigned to you')
      case 'prs':
        return t('tasks.providerItemList.openPullRequests', 'Open pull requests')
      case 'my-prs':
        return t('tasks.providerItemList.yourPullRequests', 'Your pull requests')
      case 'review':
        return t('tasks.providerItemList.needsYourReview', 'Needs your review')
      case 'issues':
        return t('tasks.providerItemList.openIssues', 'Open issues')
    }
  }
  if (model.provider === 'jira') {
    return model.jiraFilterLabel
  }
  return model.gitlabView === 'todos'
    ? t('tasks.providerItemList.todos', 'To-dos')
    : model.gitlabFilterLabel
}

function isEdge(entry: TaskListEntry | undefined): boolean {
  return entry === undefined || entry.type === 'section'
}

export function renderMobileTasksProviderItemList(
  model: ConnectionPresentationModel,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const {
    displayedEntries,
    githubCanLoadUncountedNextPage,
    githubCanShowPagination,
    githubMode,
    githubPages,
    githubPaginationLoading,
    githubTotalPages,
    handleGitHubPageChange,
    insets,
    provider,
    refreshTasks,
    refreshing,
    sortedItems,
    taskUiReady
  } = model
  // The last list, kept before Tasks is ready, is read-only.
  const setActionItem = taskUiReady ? model.setActionItem : ignoreKeptRowPress
  const listState = renderMobileTasksListState(model, sortedItems.length, bottomBarHeight)
  if (listState) {
    return listState
  }
  const canLoadMore =
    provider === 'github' &&
    githubMode === 'items' &&
    githubCanShowPagination &&
    (githubPages.length < githubTotalPages || githubCanLoadUncountedNextPage)
  const sectioned = displayedEntries[0]?.type === 'section'
  return (
    <FlatList
      data={displayedEntries}
      extraData={colorScheme}
      keyExtractor={(entry) => entry.key}
      contentContainerStyle={{ paddingBottom: 16 + Math.max(insets.bottom, bottomBarHeight) }}
      ListHeaderComponent={
        sectioned ? undefined : <MobileTaskListHeader title={listHeading(model)} first />
      }
      refreshing={refreshing}
      onRefresh={refreshTasks}
      onEndReached={canLoadMore ? () => void handleGitHubPageChange(githubPages.length) : undefined}
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        githubPaginationLoading ? (
          <View className="items-center py-4">
            <Spinner />
          </View>
        ) : undefined
      }
      renderItem={({ item: entry, index }) => {
        if (entry.type === 'section') {
          return <MobileTaskListHeader title={entry.label} first={index === 0} />
        }
        const item = entry.item
        return (
          <MobileTaskRow
            item={item}
            last={isEdge(displayedEntries[index + 1])}
            onPress={() => {
              if (item.provider === 'gitlabTodo') {
                void openExternalLink(item.source.targetUrl)
                return
              }
              setActionItem(item)
            }}
          />
        )
      }}
    />
  )
}
