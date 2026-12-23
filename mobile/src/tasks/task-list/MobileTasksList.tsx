import { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { openExternalLink } from '../../platform/external-links/external-link'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { renderMobileTasksListState } from './mobile-tasks-list-state'
import { TaskListRow } from './TaskListRow'
import { useSteadyEntries } from './use-steady-entries'

// Within a row's height of the top, new rows above are in sight.
const AT_TOP = 40
const entryKey = (entry: TaskListEntry) => entry.key

function listHeading(model: ConnectionPresentationModel): string {
  const { t, taskState, tasksView } = model
  if (model.hasSearch) {
    return t('tasks.providerItemList.results', 'Results')
  }
  if (tasksView === 'issues') {
    return taskState === 'open'
      ? t('tasks.providerItemList.openIssues', 'Open issues')
      : t('tasks.providerItemList.closedIssues', 'Closed issues')
  }
  return taskState === 'open'
    ? t('tasks.providerItemList.openPullRequests', 'Open pull requests')
    : taskState === 'merged'
      ? t('tasks.providerItemList.mergedPullRequests', 'Merged pull requests')
      : t('tasks.providerItemList.closedPullRequests', 'Closed pull requests')
}

function Heading({ title, count, first }: { title: string; count?: number; first: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.heading, first && styles.headingFirst]}>
      <Text style={styles.headingText} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {count === undefined ? null : <Text style={styles.count}>{count}</Text>}
    </View>
  )
}

/** A tab's tasks from every source: For you in its sections, Issues and Pull requests as one list. */
export function MobileTasksList(props: {
  model: ConnectionPresentationModel
  bottomBarHeight: number
}) {
  const { model, bottomBarHeight } = props
  const listState = renderMobileTasksListState(
    model,
    model.displayedEntries.length,
    bottomBarHeight
  )
  if (listState) {
    return listState
  }
  // Another tab, search or filter is another list, which starts at its top.
  const listId = [
    model.tasksView,
    model.taskState,
    model.taskSort,
    model.searchText,
    model.shownSources.join(),
    [...model.effectiveRepoIds].join(),
    [...model.selectedLinearTeamIds].join(),
    model.selectedLinearWorkspaceId,
    model.jiraConnection.selection,
    model.selectedGitLabTodoRepoId
  ].join('\n')
  return <TaskRows key={listId} {...props} />
}

function TaskRows({
  model,
  bottomBarHeight
}: {
  model: ConnectionPresentationModel
  bottomBarHeight: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const {
    colorScheme,
    colors,
    githubCanLoadUncountedNextPage,
    githubCanRetryPage,
    githubCanShowPagination,
    githubPages,
    githubPaginationLoading,
    githubTotalPages,
    handleGitHubPageChange,
    insets,
    giteaItemDetailSupported,
    listsGitHub,
    loadMoreTaskStreams,
    loading,
    openWorkspaceCreate,
    refreshTasks,
    refreshing,
    retryGitHubPage,
    retryLoadMoreTaskStreams,
    setActionItem,
    streamCanRetryLoadMore,
    streamLoadedPages,
    streamsHasMore,
    streamsLoadingMore,
    streamsReading,
    taskSort,
    taskUiReady,
    tasksView,
    workspaceFor
  } = model
  const [scrolled, setScrolled] = useState(false)
  const admitRepoSortPages = listsGitHub && tasksView !== 'for-you' && taskSort === 'repository'
  const admitForYouPages = tasksView === 'for-you'
  // Keep steady-anchor tracking on the watermarked list so kept older rows at the tail never block new pages.
  const steadyBaseEntries = useSteadyEntries(
    model.steadyBaseEntries,
    scrolled,
    admitRepoSortPages
      ? {
          admitGitHubPage: githubPaginationLoading && !refreshing && !loading,
          githubPageCount: githubPages.length
        }
      : admitForYouPages
        ? {
            admitGitHubPage: Boolean(streamsLoadingMore) && !refreshing && !loading,
            githubPageCount: streamLoadedPages ?? 1
          }
        : undefined
  )
  const displayedEntries = useMemo(
    () =>
      model.keptOtherEntries.length === 0
        ? steadyBaseEntries
        : [...steadyBaseEntries, ...model.keptOtherEntries],
    [model.keptOtherEntries, steadyBaseEntries]
  )
  const openItem = useCallback(
    (item: TaskItem) => {
      if (item.provider === 'gitlabTodo') {
        void openExternalLink(item.source.targetUrl)
      } else if (!taskUiReady) {
        // The last list, kept before Tasks is ready, is read-only.
      } else if (item.provider === 'gitea' && !giteaItemDetailSupported) {
        // Older hosts have no Gitea detail read for phones.
        openWorkspaceCreate(item)
      } else {
        setActionItem(item)
      }
    },
    [giteaItemDetailSupported, openWorkspaceCreate, setActionItem, taskUiReady]
  )
  const extraData = useMemo(
    () => [colorScheme, workspaceFor, openItem],
    [colorScheme, workspaceFor, openItem]
  )
  const renderEntry = useCallback(
    ({ item: entry, index }: { item: TaskListEntry; index: number }) =>
      entry.type === 'section' ? (
        <Heading title={entry.label} count={entry.count} first={index === 0} />
      ) : (
        <TaskListRow
          item={entry.item}
          section={entry.section}
          workspace={workspaceFor(entry.item)}
          onPress={openItem}
        />
      ),
    [openItem, workspaceFor]
  )
  const canLoadMoreGitHub =
    listsGitHub &&
    githubCanShowPagination &&
    (githubPages.length < githubTotalPages || githubCanLoadUncountedNextPage)
  const canLoadMoreStreams =
    !listsGitHub &&
    taskUiReady &&
    Boolean(streamsHasMore) &&
    !streamsLoadingMore &&
    !streamsReading &&
    !streamCanRetryLoadMore &&
    !loading &&
    !refreshing
  const canLoadMore = canLoadMoreGitHub || canLoadMoreStreams
  const paginationLoading = listsGitHub ? githubPaginationLoading : Boolean(streamsLoadingMore)
  const canRetryPage =
    taskUiReady &&
    (listsGitHub
      ? githubCanRetryPage
      : Boolean(streamCanRetryLoadMore) &&
        !streamsLoadingMore &&
        !streamsReading &&
        !loading &&
        !refreshing)
  return (
    <FlatList
      onScroll={({ nativeEvent }) => setScrolled(nativeEvent.contentOffset.y > AT_TOP)}
      scrollEventThrottle={100}
      data={displayedEntries}
      extraData={extraData}
      keyExtractor={entryKey}
      contentContainerStyle={{
        paddingBottom: spacing.lg + Math.max(insets.bottom, bottomBarHeight)
      }}
      ListHeaderComponent={
        displayedEntries[0]?.type === 'section' ? undefined : (
          <Heading title={listHeading(model)} first />
        )
      }
      refreshing={refreshing}
      onRefresh={refreshTasks}
      onEndReached={
        canLoadMore
          ? () =>
              void (listsGitHub
                ? handleGitHubPageChange(githubPages.length)
                : loadMoreTaskStreams())
          : undefined
      }
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        paginationLoading ? (
          <View style={styles.footer}>
            <ActivityIndicator size="small" color={colors.textMuted} />
          </View>
        ) : canRetryPage ? (
          <View style={styles.footer}>
            <MobileStateButton
              label={model.t('common.retry', 'Retry')}
              onPress={() => void (listsGitHub ? retryGitHubPage() : retryLoadMoreTaskStreams())}
            />
          </View>
        ) : canLoadMoreStreams ? (
          <View style={styles.footer}>
            <MobileStateButton
              label={model.t('tasks.providerItemList.showMore', 'Show more')}
              onPress={() => void loadMoreTaskStreams()}
            />
          </View>
        ) : undefined
      }
      renderItem={renderEntry}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  heading: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg + spacing.xs,
    paddingBottom: spacing.xs
  },
  headingFirst: { paddingTop: spacing.md },
  headingText: { ...type.sectionHeaderProminent, flex: 1, minWidth: 0, color: colors.textPrimary },
  count: { ...type.meta, color: colors.textMuted },
  footer: { paddingVertical: spacing.lg, alignItems: 'center' }
}))
