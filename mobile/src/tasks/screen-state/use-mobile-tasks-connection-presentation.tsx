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
import { taskBaseQuery } from '../task-list/task-view'
import { tasksEmptyLabel } from '../task-list/mobile-task-view-options'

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
  // Until the first read settles, an empty list is unread, not empty: keep the spinner up.
  const listed = tasksView === 'board' ? model.items.length : model.displayedEntries.length
  const error = model.error || model.streamNotice
  const loading =
    model.loading ||
    (connState === 'connected' && !model.taskListSettled && !error) ||
    // Every source's rows arrive together, so none push in above the others.
    (connState === 'connected' && !model.streamsSettled)
  const revalidating = model.revalidating || (model.streamsReading && listed > 0)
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
    emptyLabel,
    error,
    hasSearch,
    isGithubProjectSearch,
    loading,
    revalidating,
    showsKeptRows
  }
}

export type ConnectionPresentationModel = ReturnType<typeof useMobileTasksConnectionPresentation>
