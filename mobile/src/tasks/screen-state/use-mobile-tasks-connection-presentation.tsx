import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspacesModel } from '../task-workspaces/use-task-workspaces'
import type { ProjectBoard } from '../project-board/use-project-board'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'
import { groupFieldStylesSheet } from '../../components/composer-input/composer-input-styles'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import { useHostScreenConnection } from '../../transport/connection/client-context-connection-metrics'
import { taskProject } from '../repositories/mobile-tasks-repository-presentation'
import {
  itemEntries,
  mergeWithGitHub,
  missingKeptOtherEntries,
  newestFirst,
  otherSourceItems,
  projectEntries
} from '../task-list/task-entries'
import { taskBaseQuery } from '../task-list/task-view'
import { tasksEmptyLabel } from '../task-list/mobile-task-view-options'

const EMPTY_ENTRIES: TaskListEntry[] = []
const EMPTY_ITEMS: TaskItem[] = []
const EMPTY_KEYS: ReadonlySet<string> = new Set()
const EMPTY_SOURCE_ERRORS: TaskWorkspacesModel['githubSourceErrors'] = []
const EMPTY_SOURCE_FALLBACKS: TaskWorkspacesModel['githubSourceFallbacks'] = []

type GithubListSyncState = {
  key: string
  stalePages: TaskWorkspacesModel['githubPages'] | null
}

type KeptPendingOtherRowsState = {
  key: string
  keys: ReadonlySet<string>
}

function nextKeptPendingOtherRowsState(
  current: KeptPendingOtherRowsState,
  listKey: string,
  trackedPendingItems: readonly TaskItem[]
): KeptPendingOtherRowsState | null {
  if (listKey === '') {
    return current.key !== '' || current.keys.size > 0 ? { key: '', keys: EMPTY_KEYS } : null
  }
  if (trackedPendingItems.length === 0) {
    return current.key !== listKey && current.keys.size > 0
      ? { key: listKey, keys: EMPTY_KEYS }
      : null
  }
  if (current.key !== listKey) {
    return { key: listKey, keys: new Set(trackedPendingItems.map((item) => item.key)) }
  }
  let missing = false
  for (const item of trackedPendingItems) {
    if (!current.keys.has(item.key)) {
      missing = true
      break
    }
  }
  if (!missing) {
    return null
  }
  const keys = new Set(current.keys)
  for (const item of trackedPendingItems) {
    keys.add(item.key)
  }
  return { key: listKey, keys }
}

// Isolated so React Compiler keeps memoizing useMobileTasksConnectionPresentation while
// tracking committed pending rows without triggering extra screen renders (STA-32888).
function useKeptPendingOtherKeys(
  keptOtherRowsKey: string,
  githubListPending: boolean,
  trackedPendingItems: readonly TaskItem[]
): ReadonlySet<string> {
  const keptPendingOthersRef = useRef<KeptPendingOtherRowsState>({
    key: '',
    keys: EMPTY_KEYS
  })
  useLayoutEffect(() => {
    const next = nextKeptPendingOtherRowsState(
      keptPendingOthersRef.current,
      keptOtherRowsKey,
      trackedPendingItems
    )
    if (next !== null) {
      keptPendingOthersRef.current = next
    }
  }, [keptOtherRowsKey, trackedPendingItems])
  return !githubListPending &&
    keptOtherRowsKey !== '' &&
    keptPendingOthersRef.current.key === keptOtherRowsKey
    ? keptPendingOthersRef.current.keys
    : EMPTY_KEYS
}

function nextGithubListSyncState(
  current: GithubListSyncState,
  canLoadGitHub: boolean,
  loading: boolean,
  githubListKey: string,
  currentGithubPages: TaskWorkspacesModel['githubPages'] | null
): GithubListSyncState | null {
  if (!canLoadGitHub || githubListKey === '') {
    if (currentGithubPages === null && (current.key !== '' || current.stalePages !== null)) {
      return { key: '', stalePages: null }
    }
    return null
  }
  if (currentGithubPages === null) {
    return current.key === githubListKey && current.stalePages === null
      ? null
      : { key: githubListKey, stalePages: null }
  }
  if (current.key === '') {
    return loading ? null : { key: githubListKey, stalePages: null }
  }
  if (current.key === githubListKey) {
    return current.stalePages === null ? null : { key: githubListKey, stalePages: null }
  }
  if (current.stalePages === null) {
    return { key: current.key, stalePages: currentGithubPages }
  }
  if (!loading && current.stalePages !== currentGithubPages) {
    return { key: githubListKey, stalePages: null }
  }
  return null
}

/** True while `githubPages` still holds the rows of the filter shown before this one. */
function useShowsStaleGithubRows(
  githubListKey: string,
  canLoadGitHub: boolean,
  loading: boolean,
  githubPages: TaskWorkspacesModel['githubPages']
): boolean {
  // Stale pages are kept only when the filter changes, so loads and refreshes of one filter cause no extra render.
  const currentPages = githubPages.length > 0 ? githubPages : null
  const [sync, setSync] = useState<GithubListSyncState>(() => ({
    key: canLoadGitHub ? githubListKey : '',
    stalePages: null
  }))
  const nextSync = nextGithubListSyncState(
    sync,
    canLoadGitHub,
    loading,
    githubListKey,
    currentPages
  )
  if (nextSync !== null) {
    setSync(nextSync)
  }
  return (
    canLoadGitHub &&
    githubListKey !== '' &&
    currentPages !== null &&
    sync.key !== '' &&
    sync.key !== githubListKey &&
    (sync.stalePages === null || sync.stalePages === currentPages)
  )
}

/** `loading` shows the spinner in place of the list, `revalidating` marks rows already up as being read again. */
function tasksReadProgress(
  model: TaskWorkspacesModel,
  githubListPending: boolean,
  listed: number
): { loading: boolean; revalidating: boolean } {
  const connected = model.connState === 'connected'
  if (model.tasksView === 'board') {
    const failed = model.error || model.streamNotice
    return {
      loading: model.loading || (connected && !model.taskListSettled && !failed),
      revalidating: model.revalidating
    }
  }
  // The list settled before a drop says nothing of the one still to be read after it.
  const listUnread = (!model.taskListSettled || !model.taskStateHydrated) && !model.error
  const pendingRead = githubListPending || (connected && (listUnread || !model.streamsSettled))
  return {
    loading: listed === 0 && pendingRead,
    revalidating: model.revalidating || (listed > 0 && (githubListPending || model.streamsReading))
  }
}

// Repos on another server can still read GitHub without the computer's own `gh`.
function githubReadFailed(model: TaskWorkspacesModel): boolean {
  if (model.tasksView === 'board') {
    return model.provider === 'github' && model.error !== ''
  }
  return model.listsGitHub ? model.error !== '' && model.githubListFailed : model.githubStreamFailed
}

export function useMobileTasksConnectionPresentation(
  model: TaskWorkspacesModel,
  board: Pick<
    ProjectBoard,
    'appliedGithubProjectSearch' | 'githubProjectSearch' | 'githubProjectTable'
  >
) {
  const { appliedGithubProjectSearch, githubProjectSearch, githubProjectTable } = board
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const {
    connState,
    connectionInputs,
    githubKind,
    githubMode,
    provider,
    query,
    taskState,
    tasksView
  } = model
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
  const showsStaleGithubRows = useShowsStaleGithubRows(
    githubListKey,
    canLoadGitHub,
    model.loading,
    model.githubPages
  )
  const githubListPending =
    connState === 'connected' &&
    tasksView !== 'for-you' &&
    tasksView !== 'board' &&
    model.listsGitHub &&
    (model.loading ||
      (canLoadGitHub && !model.taskListSettled && !model.error) ||
      showsStaleGithubRows)
  const isMixedList = tasksView === 'issues' || tasksView === 'prs'
  const keptOtherRowsKey = isMixedList ? githubListKey : ''
  const otherItems = useMemo<readonly TaskItem[]>(
    () => (isMixedList ? otherSourceItems(model.streamRows, tasksView, taskState) : EMPTY_ITEMS),
    [isMixedList, model.streamRows, taskState, tasksView]
  )
  const pendingNewestOtherItems = useMemo<readonly TaskItem[]>(() => {
    if (!githubListPending || !isMixedList || model.taskSort === 'repository') {
      return EMPTY_ITEMS
    }
    return otherItems.length === 0 ? EMPTY_ITEMS : mergeWithGitHub([], otherItems, false)
  }, [githubListPending, isMixedList, model.taskSort, otherItems])
  // Remember non-GitHub rows shown while GitHub loads under Newest sort so its date watermark does not hide them.
  const trackedPendingItems = model.taskSort === 'updated' ? pendingNewestOtherItems : EMPTY_ITEMS
  const keptOtherKeys = useKeptPendingOtherKeys(
    keptOtherRowsKey,
    githubListPending,
    trackedPendingItems
  )
  // While GitHub's read for this filter is pending, project only ready stream rows so stale GitHub rows never leak.
  const steadyBaseEntries = useMemo<TaskListEntry[]>(() => {
    if (!githubListPending || !isMixedList) {
      return model.displayedEntries
    }
    if (otherItems.length === 0) {
      return EMPTY_ENTRIES
    }
    if (model.taskSort === 'repository') {
      return projectEntries(newestFirst(otherItems), (item) => taskProject(item, model.reposById))
    }
    return pendingNewestOtherItems.length === 0
      ? EMPTY_ENTRIES
      : itemEntries(pendingNewestOtherItems)
  }, [
    githubListPending,
    isMixedList,
    model.displayedEntries,
    model.reposById,
    model.taskSort,
    otherItems,
    pendingNewestOtherItems
  ])
  const keptOtherEntries = useMemo<TaskListEntry[]>(() => {
    if (
      githubListPending ||
      !isMixedList ||
      model.taskSort !== 'updated' ||
      !model.githubHasMorePages ||
      keptOtherKeys.size === 0
    ) {
      return EMPTY_ENTRIES
    }
    const missing = missingKeptOtherEntries(steadyBaseEntries, otherItems, keptOtherKeys)
    return missing.length === 0 ? EMPTY_ENTRIES : missing
  }, [
    githubListPending,
    isMixedList,
    keptOtherKeys,
    model.githubHasMorePages,
    model.taskSort,
    otherItems,
    steadyBaseEntries
  ])
  const displayedEntries = useMemo<TaskListEntry[]>(
    () =>
      keptOtherEntries.length === 0
        ? steadyBaseEntries
        : [...steadyBaseEntries, ...keptOtherEntries],
    [keptOtherEntries, steadyBaseEntries]
  )
  // Until a source has rows to show (or every source settles), an empty list is unread, not empty: keep the spinner up.
  const listed = tasksView === 'board' ? model.items.length : displayedEntries.length
  const error = model.error || model.streamNotice
  const { loading, revalidating } = tasksReadProgress(model, githubListPending, listed)
  // Before Tasks is ready (connecting, offline, or waiting on its first read), the last list stays up, read-only.
  const showsKeptRows =
    !model.tasksSupported &&
    !model.tasksUnsupported &&
    (isGithubProjectSearch ? githubProjectTable !== null : listed > 0)
  const githubNeedsSetup = model.githubMissing && githubReadFailed(model)
  const { verdict: headerVerdict, waiting: waitingForHost } = useHostScreenConnection(
    connState,
    connectionInputs,
    t,
    showsKeptRows || model.tasksUnsupported ? undefined : model.hostId
  )
  return {
    ...model,
    colors,
    groupFieldStyles,
    styles,
    t,
    headerVerdict,
    waitingForHost,
    baseQuery,
    displayedEntries,
    keptOtherEntries,
    steadyBaseEntries,
    emptyLabel,
    error,
    githubListPending,
    githubNeedsSetup,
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
