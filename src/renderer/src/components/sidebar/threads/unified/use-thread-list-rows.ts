import { useCallback, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useShallow } from '@/store/shallow'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { filterProjectGroupsForVisibleHosts } from '#shared/sidebar-list/hosts/host-filtering'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from '../../worktree-list/listing/pending-worktree-creation-keys'
import { useFrontThreadKey } from '../use-front-thread-key'
import { plainTerminalKey } from './plain-terminal-threads'
import { usePinnedThreadKeys } from './pinned-threads'
import { filterListedThreads } from './thread-list-filter'
import { arrangeThreadListProjects } from './thread-list-projects'
import { createThreadOrder, threadSortTime } from './thread-sort'
import {
  buildThreadListRows,
  createThreadListRowsBuilder,
  type ThreadListRowsBuilder
} from './unified-thread-rows'
import type { useListedThreads } from './use-listed-threads'
import { useThreadListLanes } from './use-thread-list-lanes'

/** The thread list's rows, and `build` for the same rows under other folds. */
export function useThreadListRows(
  list: ReturnType<typeof useListedThreads>,
  view: UnifiedSidebarView,
  filter?: { query: string; unreadOnly: boolean }
) {
  const t = useTranslate()
  const pinnedKeys = usePinnedThreadKeys()
  const { active, snoozed, archived, workspaces, shownWorkspaces, repoMap, present } = list
  const { offlineCopies } = list
  const { hostIds, projectFilter, records, folded, repos, projectGroups, emptyRepoIds } = list
  const { threadGroupBy } = view
  const query = filter?.query ?? ''
  const unreadOnly = filter?.unreadOnly ?? false
  const filtering = query.trim() !== '' || unreadOnly
  const visibleActive = useMemo(
    () => (filtering ? filterListedThreads(active, query, unreadOnly) : active),
    [active, filtering, query, unreadOnly]
  )
  const visibleSnoozed = useMemo(
    () => (filtering ? { ...snoozed, length: 0, visible: [], rows: () => [] } : snoozed),
    [filtering, snoozed]
  )
  const visibleArchived = useMemo(
    () => (filtering ? filterListedThreads(archived, query, unreadOnly) : archived),
    [archived, filtering, query, unreadOnly]
  )
  const lanes = useThreadListLanes(threadGroupBy, repoMap, visibleActive, shownWorkspaces)
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const toggleMore = (key: string): void =>
    setOpened((keys) => {
      const next = new Set(keys)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  const openMore = useCallback((key: string): void => {
    setOpened((keys) => {
      if (keys.has(key)) {
        return keys
      }
      const next = new Set(keys)
      next.add(key)
      return next
    })
  }, [])
  const projectOrderBy = useAppStoreKey('projectOrderBy')
  const { projects, setups } = useProjectHostSetupProjection()
  const groupingSettings = useAppStoreKey('settings', getProjectGroupingSettings)
  const projectGrouping = useMemo(
    () => ({ projects, projectHostSetups: setups, groupingSettings }),
    [projects, setups, groupingSettings]
  )
  const [order] = useState(createThreadOrder)
  const ordered = useMemo(
    () => order(visibleActive, threadSortTime(threadGroupBy, records, present)),
    [order, visibleActive, threadGroupBy, records, present]
  )
  const live = useMemo(
    () => new Map(visibleActive.map((row) => [row.paneKey, row])),
    [visibleActive]
  )
  const frontKey = useFrontThreadKey(true, (tabId) =>
    [`launch-${tabId}`, plainTerminalKey(tabId)].find((key) => live.has(key))
  )
  // Creation IDs alone, so progress does not rebuild the list.
  const pendingKeys = useAppStoreKey(
    'pendingWorktreeCreations',
    useShallow((creations) => selectPendingWorktreeCreationKeys(creations))
  )
  const pending = useMemo(() => toPendingCreationRefs(pendingKeys), [pendingKeys])
  const catalog = useMemo(
    () => ({
      repos,
      repoMap,
      projectGroups: filterProjectGroupsForVisibleHosts(
        projectGroups,
        hostIds && new Set(hostIds),
        LOCAL_EXECUTION_HOST_ID
      ),
      projectGrouping,
      projectOrderBy,
      emptyRepoIds,
      hideEmptyGroups: projectFilter
    }),
    [
      repos,
      repoMap,
      projectGroups,
      hostIds,
      projectGrouping,
      projectOrderBy,
      emptyRepoIds,
      projectFilter
    ]
  )
  const arranged = useMemo(
    () =>
      threadGroupBy === 'repo'
        ? arrangeThreadListProjects(
            { threads: ordered.sorted, workspaces, pending },
            catalog,
            ordered.timeOf
          )
        : null,
    [ordered, workspaces, pending, catalog, threadGroupBy]
  )
  const build = useMemo<ThreadListRowsBuilder>(
    () =>
      createThreadListRowsBuilder(
        (folds, options) =>
          buildThreadListRows({
            threads: ordered.sorted,
            live,
            present,
            arranged,
            snoozed: visibleSnoozed,
            archived: visibleArchived,
            records,
            workspaces,
            pending: filtering ? [] : pending,
            pinnedKeys,
            pinnedLabel: t('threads.pinned', 'Pinned'),
            hideWorkspaces: filtering,
            // The lanes have a Done of their own.
            archivedLabel: lanes
              ? t('sidebar.unified.doneThreads', 'Threads marked done')
              : t('threads.done', 'Done'),
            snoozedLabel: t('threads.snooze.section', 'Snoozed'),
            groupBy: threadGroupBy,
            lanes,
            folded: folds,
            opened,
            uncapped: filtering || options?.uncapped,
            frontKey,
            shownWorkspaces,
            offlineCopies
          }),
        opened,
        openMore
      ),
    [
      ordered,
      live,
      present,
      arranged,
      visibleSnoozed,
      visibleArchived,
      records,
      workspaces,
      filtering,
      pending,
      pinnedKeys,
      t,
      threadGroupBy,
      lanes,
      opened,
      openMore,
      frontKey,
      shownWorkspaces,
      offlineCopies
    ]
  )
  const unreadCount = useMemo(
    () => active.reduce((count, row) => count + (row.unread ? 1 : 0), 0),
    [active]
  )
  const rows = useMemo(() => build(folded), [build, folded])
  return { rows, build, folded, frontKey, toggleMore, pinnedKeys, unreadCount, filtering }
}
