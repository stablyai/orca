import { useCallback } from 'react'
import { ActivityIndicator, FlatList, Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { openExternalLink } from '../../platform/external-links/external-link'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { renderMobileTasksListState } from './mobile-tasks-list-state'
import { TaskListRow } from './TaskListRow'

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
export function MobileTasksList({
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
    displayedEntries,
    githubCanLoadUncountedNextPage,
    githubCanRetryPage,
    githubCanShowPagination,
    githubPages,
    githubPaginationLoading,
    githubTotalPages,
    handleGitHubPageChange,
    insets,
    listsGitHub,
    refreshTasks,
    refreshing,
    retryGitHubPage,
    setActionItem,
    taskUiReady,
    workspaceFor
  } = model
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
  const listState = renderMobileTasksListState(model, displayedEntries.length, bottomBarHeight)
  if (listState) {
    return listState
  }
  const canLoadMore =
    listsGitHub &&
    githubCanShowPagination &&
    (githubPages.length < githubTotalPages || githubCanLoadUncountedNextPage)
  return (
    <FlatList
      key={model.tasksView}
      data={displayedEntries}
      extraData={[colorScheme, workspaceFor]}
      keyExtractor={(entry) => entry.key}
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
      onEndReached={canLoadMore ? () => void handleGitHubPageChange(githubPages.length) : undefined}
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        githubPaginationLoading ? (
          <View style={styles.footer}>
            <ActivityIndicator size="small" color={colors.textMuted} />
          </View>
        ) : taskUiReady && listsGitHub && githubCanRetryPage ? (
          <View style={styles.footer}>
            <MobileStateButton
              label={model.t('common.retry', 'Retry')}
              onPress={() => void retryGitHubPage()}
            />
          </View>
        ) : undefined
      }
      renderItem={({ item: entry, index }) =>
        entry.type === 'section' ? (
          <Heading title={entry.label} count={entry.count} first={index === 0} />
        ) : (
          <TaskListRow
            item={entry.item}
            section={entry.section}
            workspace={workspaceFor(entry.item)}
            onPress={openItem}
          />
        )
      }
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
