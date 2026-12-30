import { useCallback, useMemo, useState } from 'react'
import { FlatList, Text, View } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import type { ListRows } from '../../components/motion/list-moves'
import { ListMoves, ListMovesRow } from '../../components/motion/ListMoves'
import { openExternalLink } from '../../platform/external-links/external-link'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { renderMobileTasksListState } from './mobile-tasks-list-state'
import { TaskListRow } from './TaskListRow'
import { useListTouched } from './use-list-touched'
import { useSteadyEntries } from './use-steady-entries'
import { useTaskListPlace, type TaskTabLists } from './use-task-list-place'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { LoadedContent } from '../../components/motion/LoadedContent'

const entryKey = (entry: TaskListEntry) => entry.key

type TasksListProps = {
  model: ConnectionPresentationModel
  bottomBarHeight: number
  tabLists: TaskTabLists
}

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
export function MobileTasksList(props: TasksListProps) {
  const { model, bottomBarHeight } = props
  const listState = renderMobileTasksListState(
    model,
    model.displayedEntries.length,
    bottomBarHeight
  )
  if (listState) {
    return listState
  }
  // Another search or filter is another list, which starts at its top.
  const listId = [
    model.hostId,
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
  return <TaskRows key={listId} {...props} listId={listId} />
}

function TaskRows({
  model,
  bottomBarHeight,
  tabLists,
  listId
}: TasksListProps & { listId: string }) {
  const styles = useThemedStyles(stylesSheet)
  const {
    colorScheme,
    colors,
    connState,
    githubCanLoadUncountedNextPage,
    githubCanRetryPage,
    githubCanShowPagination,
    githubListPending,
    githubPages,
    githubPaginationLoading,
    githubTotalPages,
    handleGitHubPageChange,
    insets,
    keptListPending,
    listsGitHub,
    loadMoreTaskStreams,
    loading,
    pullTasks,
    pullingTasks,
    refreshing,
    retryGitHubPage,
    retryLoadMoreTaskStreams,
    setActionItem,
    streamCanRetryLoadMore,
    streamLoadedPages,
    streamsHasMore,
    streamsLoadingMore,
    streamsReading,
    streamsSettled,
    taskSort,
    taskUiReady,
    tasksView,
    workspaceFor
  } = model
  const [rows] = useState<ListRows>(() => new Map())
  const place = useTaskListPlace({
    tabLists,
    tab: tasksView,
    listId,
    entries: model.displayedEntries,
    filling:
      githubListPending ||
      (listsGitHub && keptListPending) ||
      (connState === 'connected' && !streamsSettled)
  })
  const { touched, touchProps, keepTouched } = useListTouched()
  const admitRepoSortPages = listsGitHub && tasksView !== 'for-you' && taskSort === 'repository'
  const admitForYouPages = tasksView === 'for-you'
  // Keep steady-anchor tracking on the watermarked list so kept older rows at the tail never block new pages.
  const steadyBaseEntries = useSteadyEntries(
    model.steadyBaseEntries,
    { scrolled: place.scrolled, touched },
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
  const displayedEntries = useMemo(() => {
    if (model.keptOtherEntries.length === 0) {
      return steadyBaseEntries
    }
    // A touched list still holds rows that have since become kept ones.
    const steady = new Set(steadyBaseEntries.map(entryKey))
    return [
      ...steadyBaseEntries,
      ...model.keptOtherEntries.filter((entry) => !steady.has(entry.key))
    ]
  }, [model.keptOtherEntries, steadyBaseEntries])
  const openItem = useCallback(
    (item: TaskItem) => {
      if (item.provider === 'gitlabTodo') {
        void openExternalLink(item.source.targetUrl)
      } else if (taskUiReady) {
        // The last list, kept before Tasks is ready, is read-only.
        setActionItem(item)
      }
    },
    [setActionItem, taskUiReady]
  )
  const extraData = useMemo(
    () => [colorScheme, workspaceFor, openItem],
    [colorScheme, workspaceFor, openItem]
  )
  const renderEntry = useCallback(
    ({ item: entry, index }: { item: TaskListEntry; index: number }) => (
      <ListMovesRow id={entry.key} rows={rows}>
        {entry.type === 'section' ? (
          <Heading title={entry.label} count={entry.count} first={index === 0} />
        ) : (
          <TaskListRow
            item={entry.item}
            section={entry.section}
            workspace={workspaceFor(entry.item)}
            onPress={openItem}
          />
        )}
      </ListMovesRow>
    ),
    [openItem, rows, workspaceFor]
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
    <LoadedContent
      style={styles.list}
      {...touchProps}
      onTouchStart={() => {
        place.stopRestoring()
        touchProps.onTouchStart()
      }}
    >
      <FlatList
        ref={place.list}
        initialNumToRender={place.initialNumToRender}
        onScroll={(event) => {
          keepTouched()
          place.onScroll(event)
        }}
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
        refreshControl={<RefreshControl refreshing={pullingTasks} onRefresh={pullTasks} />}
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
            <WaitSpinner color={colors.textMuted} style={styles.footer} />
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
      <ListMoves rows={rows} data={displayedEntries} still={place.restoring} />
    </LoadedContent>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: { flex: 1 },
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
