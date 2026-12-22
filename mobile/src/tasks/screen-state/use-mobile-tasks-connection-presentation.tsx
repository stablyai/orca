import { useMemo, useState } from 'react'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspacesModel } from '../task-workspaces/use-task-workspaces'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'
import {
  composerInputStylesSheet,
  groupFieldStylesSheet
} from '../../components/composer-input/composer-input-styles'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import { classifyConnection } from '../../transport/connection/connection-health'
import { taskProject } from '../repositories/mobile-tasks-repository-presentation'
import {
  groupByProject,
  itemEntries,
  mergeWithGitHub,
  otherSourceItems,
  projectEntries
} from '../task-list/task-entries'
import { taskBaseQuery } from '../task-list/task-view'
import { tasksEmptyLabel } from '../task-list/mobile-task-view-options'

const EMPTY_ENTRIES: TaskListEntry[] = []
const EMPTY_SOURCE_ERRORS: TaskWorkspacesModel['githubSourceErrors'] = []
const EMPTY_SOURCE_FALLBACKS: TaskWorkspacesModel['githubSourceFallbacks'] = []

export function useMobileTasksConnectionPresentation(model: TaskWorkspacesModel) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const {
    appliedGithubProjectSearch,
    connState,
    githubKind,
    githubMode,
    githubProjectSearch,
    lastConnectedAt,
    provider,
    query,
    reconnectAttempts,
    relayRecovery,
    taskState,
    tasksView
  } = model
  const headerVerdict = classifyConnection(
    {
      state: connState,
      reconnectAttempts,
      lastConnectedAt,
      ...relayRecovery
    },
    t
  )
  const isGithubProjectSearch = provider === 'github' && githubMode === 'project'
  // What the tab lists by itself is a filter, not a search, so only words added to it count as one.
  const baseQuery = provider === 'github' ? taskBaseQuery(githubKind, taskState) : ''
  const hasSearch = isGithubProjectSearch
    ? githubProjectSearch.length > 0 || (appliedGithubProjectSearch?.length ?? 0) > 0
    : query.trim() !== baseQuery
  const emptyLabel =
    connState !== 'connected'
      ? t('tasks.connectionPresentation.connectToHost', 'Connect to a host to load tasks')
      : hasSearch
        ? t('tasks.connectionPresentation.noMatchingTasks', 'No matching tasks')
        : tasksEmptyLabel(t, tasksView, taskState)
  const canLoadGitHub =
    connState === 'connected' &&
    model.tasksSupported &&
    model.taskStateHydrated &&
    model.client !== null
  const githubListKey =
    tasksView !== 'for-you' && tasksView !== 'board' && model.listsGitHub
      ? JSON.stringify([
          model.hostId,
          githubKind,
          model.appliedQuery,
          [...model.selectedRepoIds].sort()
        ])
      : ''
  // Track which filter owns model.githubPages: every cache paint or load allocates a new outer array,
  // while non-load item mutations (PR check refresh, edits) leave it untouched.
  const currentGithubPages = model.githubPages.length > 0 ? model.githubPages : null
  const [syncedGithubList, setSyncedGithubList] = useState(() => ({
    key: canLoadGitHub ? githubListKey : '',
    pages: canLoadGitHub ? currentGithubPages : null
  }))
  if (
    canLoadGitHub &&
    !model.loading &&
    githubListKey !== '' &&
    (syncedGithubList.key === '' ||
      currentGithubPages !== syncedGithubList.pages ||
      currentGithubPages === null) &&
    (syncedGithubList.key !== githubListKey || syncedGithubList.pages !== currentGithubPages)
  ) {
    setSyncedGithubList({ key: githubListKey, pages: currentGithubPages })
  }
  const staleGithubItems =
    canLoadGitHub &&
    githubListKey !== '' &&
    currentGithubPages !== null &&
    syncedGithubList.key !== '' &&
    syncedGithubList.key !== githubListKey &&
    syncedGithubList.pages === currentGithubPages
  const githubListPending =
    connState === 'connected' &&
    tasksView !== 'for-you' &&
    tasksView !== 'board' &&
    model.listsGitHub &&
    (model.loading || (canLoadGitHub && !model.taskListSettled && !model.error) || staleGithubItems)
  // While GitHub's read for this filter is pending, project only ready stream rows so stale GitHub rows never leak.
  const displayedEntries = useMemo<TaskListEntry[]>(() => {
    if (!githubListPending || (tasksView !== 'issues' && tasksView !== 'prs')) {
      return model.displayedEntries
    }
    const others = otherSourceItems(model.streamRows, tasksView, taskState)
    if (others.length === 0) {
      return EMPTY_ENTRIES
    }
    if (model.taskSort === 'repository') {
      const project = (item: TaskItem) => taskProject(item, model.reposById)
      const compareProjects = (a: TaskItem, b: TaskItem) =>
        project(a).label.localeCompare(project(b).label, undefined, { sensitivity: 'base' })
      return projectEntries(groupByProject(others, compareProjects), project)
    }
    return itemEntries(mergeWithGitHub([], others, false))
  }, [
    githubListPending,
    model.displayedEntries,
    model.reposById,
    model.streamRows,
    model.taskSort,
    taskState,
    tasksView
  ])
  // Until a source has rows to show (or every source settles), an empty list is unread, not empty: keep the spinner up.
  const listed = tasksView === 'board' ? model.items.length : displayedEntries.length
  const error = model.error || model.streamNotice
  const pendingRead =
    tasksView === 'board'
      ? model.loading || (connState === 'connected' && !model.taskListSettled && !error)
      : githubListPending ||
        (connState === 'connected' && !model.taskListSettled && !model.error) ||
        (connState === 'connected' && !model.streamsSettled)
  const loading = tasksView === 'board' ? pendingRead : listed === 0 && pendingRead
  const revalidating =
    model.revalidating ||
    (tasksView !== 'board' && listed > 0 && (githubListPending || model.streamsReading))
  // Before Tasks is ready (connecting, offline, or waiting on its first read), the last list stays up, read-only.
  // A failed first read on a live connection shows its error and Retry instead.
  const showsKeptRows =
    !model.tasksSupported &&
    !model.tasksUnsupported &&
    !isGithubProjectSearch &&
    !(connState === 'connected' && error) &&
    listed > 0
  return {
    ...model,
    colors,
    composerInputStyles,
    groupFieldStyles,
    styles,
    t,
    headerVerdict,
    baseQuery,
    displayedEntries,
    emptyLabel,
    error,
    githubCanRetryPage: !githubListPending && model.githubCanRetryPage,
    githubCanShowPagination: !githubListPending && model.githubCanShowPagination,
    githubSourceErrors: githubListPending ? EMPTY_SOURCE_ERRORS : model.githubSourceErrors,
    githubSourceFallbacks: githubListPending ? EMPTY_SOURCE_FALLBACKS : model.githubSourceFallbacks,
    hasSearch,
    isGithubProjectSearch,
    loading,
    revalidating,
    showsKeptRows
  }
}

export type ConnectionPresentationModel = ReturnType<typeof useMobileTasksConnectionPresentation>
