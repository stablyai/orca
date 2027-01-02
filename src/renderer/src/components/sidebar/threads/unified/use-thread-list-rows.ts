import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useShallow } from '@/store/shallow'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import type { PendingCreationRef } from '#shared/sidebar-list/row-types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { filterProjectGroupsForVisibleHosts } from '#shared/sidebar-list/hosts/host-filtering'
import type { Worktree } from '#shared/worktree/types'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from '../../worktree-list/listing/pending-worktree-creation-keys'
import {
  getWorktreeCardReviewCacheKeys,
  resolveWorktreeCardReview
} from '../../workspace-card/review/worktree-card-review-resolution'
import { useFrontThreadKey } from '../use-front-thread-key'
import { plainTerminalKey } from './plain-terminal-threads'
import { migratePinnedThreads, usePinnedThreadKeys } from './pinned-threads'
import type { SidebarThread } from '../thread-record'
import {
  filterListedThreads,
  splitPinnedThreads,
  type ThreadFilterOptions
} from './thread-list-filter'
import { arrangeThreadListProjects } from './thread-list-projects'
import { threadRowTitle } from './thread-list-title'
import { createThreadOrder, threadSortTime } from './thread-sort'
import {
  buildThreadListRows,
  createThreadListRowsBuilder,
  type ThreadListRowsBuilder
} from './unified-thread-rows'
import { inWorkspaceOf, useUnifiedThreads } from './unified-threads-store'
import type { useListedThreads } from './use-listed-threads'
import { useThreadListLanes } from './use-thread-list-lanes'

const EMPTY_REPO_IDS: ReadonlySet<string> = new Set()
const EMPTY_WORKSPACES: readonly Worktree[] = []
const EMPTY_PENDING: readonly PendingCreationRef[] = []
const identity = <T>(value: T): T => value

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
  const hasQuery = query.trim() !== ''
  const filtering = hasQuery || unreadOnly
  const liveThreads = useUnifiedThreads((state) => (filtering ? state.threads : null))
  const livePresent = useUnifiedThreads((state) => (filtering ? state.present : null))
  const unreadCount = useUnifiedThreads((state) =>
    active.reduce((count, row) => count + (state.present(row).unread ? 1 : 0), 0)
  )
  const hostedReviewCache = useAppStoreKeyWhen(hasQuery, 'hostedReviewCache', identity, null)
  const prCache = useAppStoreKeyWhen(hasQuery, 'prCache', identity, null)
  const filterOptions = useMemo<ThreadFilterOptions>(
    () => ({
      titleOf: (thread) => threadRowTitle(thread, thread.worktree.displayName?.trim(), t),
      reviewOf: (thread) => {
        if (!hasQuery || !hostedReviewCache || !prCache || !thread.repo) {
          return null
        }
        const keys = getWorktreeCardReviewCacheKeys(thread.worktree, thread.repo, null)
        const { prDisplay } = resolveWorktreeCardReview(
          thread.worktree,
          hostedReviewCache[keys.hostedReviewCacheKey],
          prCache[keys.prCacheKey],
          t
        )
        return prDisplay ? { number: prDisplay.number, provider: prDisplay.provider } : null
      }
    }),
    [hasQuery, hostedReviewCache, prCache, t]
  )
  const refreshRow = useCallback(
    (row: SidebarThread) => (livePresent ? inWorkspaceOf(livePresent(row), row) : present(row)),
    [livePresent, present]
  )
  useEffect(() => {
    migratePinnedThreads(active, records)
  }, [active, pinnedKeys, records])
  const visibleActive = useMemo(
    () =>
      recomputeOn([liveThreads], () =>
        filtering
          ? filterListedThreads(active.map(refreshRow), query, unreadOnly, filterOptions)
          : active
      ),
    [active, filterOptions, filtering, liveThreads, query, refreshRow, unreadOnly]
  )
  const visibleSnoozed = useMemo(
    () =>
      recomputeOn([liveThreads], () => {
        if (!filtering) {
          return snoozed
        }
        const matched = filterListedThreads(
          snoozed.rows().map(refreshRow),
          query,
          unreadOnly,
          filterOptions
        )
        return { ...snoozed, length: matched.length, visible: matched, rows: () => matched }
      }),
    [filterOptions, filtering, liveThreads, query, refreshRow, snoozed, unreadOnly]
  )
  const visibleArchived = useMemo(
    () =>
      recomputeOn([liveThreads], () =>
        filtering
          ? filterListedThreads(archived.map(refreshRow), query, unreadOnly, filterOptions)
          : archived
      ),
    [archived, filterOptions, filtering, liveThreads, query, refreshRow, unreadOnly]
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
      emptyRepoIds: filtering ? EMPTY_REPO_IDS : emptyRepoIds,
      hideEmptyGroups: projectFilter || filtering
    }),
    [
      repos,
      repoMap,
      projectGroups,
      hostIds,
      projectGrouping,
      projectOrderBy,
      emptyRepoIds,
      projectFilter,
      filtering
    ]
  )
  const arranged = useMemo(
    () =>
      threadGroupBy === 'repo'
        ? arrangeThreadListProjects(
            {
              threads: filtering
                ? splitPinnedThreads(ordered.sorted, pinnedKeys, records).rest
                : ordered.sorted,
              workspaces: filtering ? EMPTY_WORKSPACES : workspaces,
              pending: filtering ? EMPTY_PENDING : pending
            },
            catalog,
            ordered.timeOf
          )
        : null,
    [ordered, workspaces, pending, catalog, threadGroupBy, filtering, pinnedKeys, records]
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
  const rows = useMemo(() => build(folded), [build, folded])
  return { rows, build, folded, frontKey, toggleMore, pinnedKeys, unreadCount, filtering }
}
