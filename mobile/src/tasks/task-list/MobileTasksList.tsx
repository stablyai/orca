import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FlatList, Platform, StyleSheet, Text, View } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { ListMoves } from '../../components/motion/ListMoves'
import { openExternalLink } from '../../platform/external-links/external-link'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { readTaskDetailAhead } from '../item-detail/task-detail-read-ahead'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { WorkspaceCreation } from '../workspace-creation/use-workspace-creation'
import { renderMobileTasksListState } from './mobile-tasks-list-state'
import { TaskListRow } from './TaskListRow'
import { useListTouched } from './use-list-touched'
import { useSteadyEntries } from './use-steady-entries'
import { newTaskTabLists, useTaskListPlace, type TaskTabLists } from './use-task-list-place'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { LoadedContent } from '../../components/motion/LoadedContent'

const entryKey = (entry: TaskListEntry) => entry.key

type TasksListProps = {
  model: ConnectionPresentationModel
  bottomBarHeight: number
  openWorkspaceCreate: WorkspaceCreation['openWorkspaceCreate']
  tabLists: TaskTabLists
}

type Waiting = {
  /** A waiting list loads no more: its next page belongs to the list that comes back. */
  paused?: boolean
  /** Counts the times the full list came back as a new one, at its top. */
  restarts?: number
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

// Another order or filter is another list, which starts at its top.
const listIdOf = (model: ConnectionPresentationModel): string =>
  [
    model.hostId,
    model.tasksView,
    model.taskState,
    model.taskSort,
    model.shownSources.join(),
    [...model.effectiveRepoIds].join(),
    [...model.selectedLinearTeamIds].join(),
    model.selectedLinearWorkspaceId,
    model.jiraConnection.selection,
    model.selectedGitLabTodoRepoId
  ].join('\n')

/** A tab's tasks from every source: For you in its sections, Issues and Pull requests as one list. */
export function MobileTasksList(props: TasksListProps) {
  const { model } = props
  const searching = model.searchText !== ''
  // The full list waits as it was behind its search, then until GitHub's rows for it are back.
  const [waits, setWaits] = useState(false)
  const [restarts, setRestarts] = useState<Readonly<Record<string, number>>>({})
  const listId = listIdOf(model)
  const hiddenToTop = useRef<(() => void) | null>(null)
  const fullRef = useRef<ConnectionPresentationModel | null>(null)
  const kept = searching || waits ? fullRef.current : null
  const full = kept && kept.displayedEntries.length > 0 && listIdOf(kept) === listId ? kept : null
  // GitHub gives back one page, or none after a failure or offline; a longer list would shrink under the reader.
  const resumes =
    full !== null &&
    full.githubPages.length < 2 &&
    model.connState === 'connected' &&
    (!model.listsGitHub ||
      // The kept rows still show a task closed during the search, so they can't stand in for GitHub's.
      (model.githubListPending
        ? full.removedTasks === model.removedTasks
        : model.githubPages.length > 0))
  const nextWaits = searching || (waits && resumes && model.githubListPending)
  if (nextWaits !== waits) {
    setWaits(nextWaits)
    if (!nextWaits && full && !resumes) {
      setRestarts({ ...restarts, [listId]: (restarts[listId] ?? 0) + 1 })
    }
  }
  useLayoutEffect(() => {
    if (!nextWaits) {
      fullRef.current = model
    }
  }, [model, nextWaits])
  return (
    <View style={styles.lists}>
      {full || !searching ? (
        // Hidden, not display:none, which would have its rows measure as empty.
        <View
          style={[StyleSheet.absoluteFill, searching && styles.covered]}
          pointerEvents={searching ? 'none' : 'auto'}
          aria-hidden={searching}
        >
          <Tasks
            {...props}
            model={nextWaits && full ? full : model}
            tabLists={
              searching ? { places: props.tabLists.places, toTop: hiddenToTop } : props.tabLists
            }
            paused={nextWaits}
            restarts={restarts[listId]}
          />
        </View>
      ) : null}
      {searching ? <SearchedTasks {...props} /> : null}
    </View>
  )
}

/** A search is a list of its own, new each time, so it leaves the tab's place alone. */
function SearchedTasks(props: TasksListProps) {
  const [{ places }] = useState(newTaskTabLists)
  return <Tasks {...props} tabLists={{ places, toTop: props.tabLists.toTop }} />
}

function Tasks({ restarts = 0, ...props }: TasksListProps & Waiting) {
  const { model, bottomBarHeight } = props
  const listState = renderMobileTasksListState(
    model,
    model.displayedEntries.length,
    bottomBarHeight
  )
  if (listState) {
    return listState
  }
  const listId = [listIdOf(model), model.searchText, restarts].join('\n')
  return <TaskRows key={listId} {...props} listId={listId} />
}

function TaskRows({
  model,
  bottomBarHeight,
  openWorkspaceCreate,
  tabLists,
  paused,
  listId
}: TasksListProps & Pick<Waiting, 'paused'> & { listId: string }) {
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
    giteaItemDetailSupported,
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
      } else if (item.provider === 'gitea' && !giteaItemDetailSupported) {
        // Older hosts have no Gitea detail read for phones.
        if (taskUiReady) {
          openWorkspaceCreate(item)
        }
      } else {
        setActionItem(item)
      }
    },
    [giteaItemDetailSupported, openWorkspaceCreate, setActionItem, taskUiReady]
  )
  const { client } = model
  const readItemAhead = useCallback(
    (item: TaskItem) => client && readTaskDetailAhead(client, item),
    [client]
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
          readAhead={readItemAhead}
          onPress={openItem}
        />
      ),
    [openItem, readItemAhead, workspaceFor]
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
  const canLoadMore = !paused && (canLoadMoreGitHub || canLoadMoreStreams)
  // No page can be asked for during a re-read. This spinner leaves with it, which has a list resting at its end ask again.
  const nextPageWaits =
    listsGitHub && model.githubHasMorePages && Boolean(paused || model.revalidating)
  const paginationLoading =
    nextPageWaits || (listsGitHub ? githubPaginationLoading : Boolean(streamsLoadingMore))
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
        {...dragDismissesKeyboard()}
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
      <ListMoves data={displayedEntries} still={place.restoring} />
    </LoadedContent>
  )
}

const styles = StyleSheet.create({
  lists: { flex: 1 },
  covered: { opacity: 0, ...Platform.select({ web: { visibility: 'hidden' } }) }
})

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
