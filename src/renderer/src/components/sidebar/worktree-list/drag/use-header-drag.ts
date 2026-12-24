import { sidebarRepos } from '../../../../../../shared/project/groups/project-group-membership-overrides'
import {
  enqueueRootProjectOrderForSidebarDrop,
  type RootProjectDrop
} from './root-project-order-commit'
import { ProjectOrderPreview } from './sidebar-project-order'
import { useCallback, useContext, useEffect, useMemo } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import '@/store/project-groups/project-group-owner-routing'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Row, WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import {
  getProjectGroupHeaderSectionEndByGroupId,
  getRootProjectHeaderSectionEndByKey,
  getRepoHeaderSectionEndBySection
} from '../viewport/worktree-header-section-boundaries'
import { projectGroupWindowDrop } from './sidebar-window-drop'
import { useHostHeaderDrag } from './host-header-drag'
import { useRepoHeaderDrag } from './project-header-drag'
import { indexProjectHeaders } from './project-header-drop'
import { useProjectGroupHeaderDrag } from './project-group-header-drag'
import {
  getProjectGroupsInSidebarOrder,
  getProjectGroupTabOrderUpdates,
  getSidebarOrderedProjectGroupHeaderIdsByBucket
} from './project-group-header-drop'
import {
  getRootProjectHeaderCountByOccurrenceKey,
  getSidebarRootProjectHeaderKeys
} from './root-project-header-drop'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
function saveRootOrder(drop: RootProjectDrop, onCommit: () => void) {
  return enqueueRootProjectOrderForSidebarDrop({
    getState: useAppStore.getState,
    ...drop,
    onCommit
  })
}

const readLiveGroups = () => getAppStoreState().projectGroups
const readLiveRepos = (): readonly Repo[] => sidebarRepos(getAppStoreState())

const EMPTY_BUCKET_MAP = new Map<string, string[]>()
const EMPTY_INDEX_MAP = new Map<string, number>()
const EMPTY_STRING_MAP = new Map<string, string>()
const EMPTY_OWNER_HOST_MAP = new Map<string, ExecutionHostId | null>()

export type WorktreeSidebarHeaderDrag = ReturnType<typeof useWorktreeSidebarHeaderDrag>

function indexById(byBucket: ReadonlyMap<string, readonly string[]>): Map<string, number> {
  if (byBucket.size === 0) {
    return EMPTY_INDEX_MAP
  }
  const map = new Map<string, number>()
  for (const ids of byBucket.values()) {
    ids.forEach((id, index) => {
      map.set(id, index)
    })
  }
  return map
}

function bucketById(byBucket: ReadonlyMap<string, readonly string[]>): Map<string, string> {
  if (byBucket.size === 0) {
    return EMPTY_STRING_MAP
  }
  const map = new Map<string, string>()
  for (const [bucketKey, ids] of byBucket) {
    for (const id of ids) {
      map.set(id, bucketKey)
    }
  }
  return map
}

export function useWorktreeSidebarHeaderDrag(args: {
  rows: HostSectionRow[]
  renderRows: readonly RenderRow[]
  firstHeaderIndex: number
  allRepoIds: string[]
  projectGroups: readonly ProjectGroup[]
  groupBy: WorktreeGroupBy
  projectOrderBy: ProjectOrderBy
  scrollRef: React.RefObject<HTMLDivElement | null>
  onReorderHostSections: (orderedHostIds: ExecutionHostId[]) => void
  onHostDragActiveChange: (active: boolean) => void
  onScrollIntent: () => void
}) {
  const {
    rows,
    renderRows,
    firstHeaderIndex,
    allRepoIds,
    projectGroups,
    groupBy,
    projectOrderBy,
    scrollRef,
    onReorderHostSections,
    onHostDragActiveChange,
    onScrollIntent
  } = args
  const preview = useContext(ProjectOrderPreview)
  const hasProjectGroups = projectGroups.length > 0
  const canReorderRepoHeaders = groupBy === 'repo' && projectOrderBy === 'manual'
  const canReorderProjectGroupHeaders = groupBy === 'repo' && hasProjectGroups
  const rootProjectHeaderKeys = useMemo(
    () =>
      hasProjectGroups
        ? getSidebarRootProjectHeaderKeys(
            projectOrderBy === 'recent'
              ? rows.filter(
                  (row) => row.type === 'host-header' || (row.type === 'header' && !row.repo)
                )
              : rows
          )
        : undefined,
    [hasProjectGroups, projectOrderBy, rows]
  )
  // Other windows list only some groups, but order them among all.
  const everyGroup = useAppStoreKey('projectGroups', (s) => (isSecondaryAppWindow() ? s : null))
  const groupById = useMemo(
    () => getProjectGroupsInSidebarOrder(everyGroup ?? projectGroups),
    [everyGroup, projectGroups]
  )
  const rootProjectHeaderCountByOccurrenceKey = useMemo(
    () => getRootProjectHeaderCountByOccurrenceKey(rootProjectHeaderKeys),
    [rootProjectHeaderKeys]
  )
  // Why: an id shared by two hosts has no single owner, so leave it unrouted rather than guess.
  const projectGroupOwnerHostIdByGroupId = useMemo(() => {
    if (!hasProjectGroups) {
      return EMPTY_OWNER_HOST_MAP
    }
    const byGroupId = new Map<string, ExecutionHostId | null>()
    for (const group of projectGroups) {
      const hostId = getRepoExecutionHostId(group)
      const existing = byGroupId.get(group.id)
      byGroupId.set(group.id, existing === undefined || existing === hostId ? hostId : null)
    }
    return byGroupId
  }, [hasProjectGroups, projectGroups])

  const commitRepoReorder = useCallback(
    (orderedIds: string[]) => {
      onScrollIntent()
      void appStoreActions.reorderRepos(orderedIds)
    },
    [onScrollIntent]
  )
  const { orderedHostIds, nonHostRows } = useMemo(() => {
    const hosts: ExecutionHostId[] = []
    const nonHosts: Row[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (row.type === 'host-header') {
        hosts.push(row.hostId)
      } else {
        nonHosts.push(row)
      }
    }
    return { orderedHostIds: hosts, nonHostRows: nonHosts }
  }, [rows])
  const hostDrag = useHostHeaderDrag({
    orderedHostIds,
    onCommit: onReorderHostSections,
    getScrollContainer: () => scrollRef.current
  })
  useEffect(() => {
    onHostDragActiveChange(hostDrag.state.draggingHostId !== null)
  }, [hostDrag.state.draggingHostId, onHostDragActiveChange])
  useEffect(() => () => onHostDragActiveChange(false), [onHostDragActiveChange])

  const sidebarProjectGroupHeaderIdsByBucket = useMemo(
    () =>
      hasProjectGroups
        ? getSidebarOrderedProjectGroupHeaderIdsByBucket(nonHostRows, groupById)
        : EMPTY_BUCKET_MAP,
    [hasProjectGroups, nonHostRows, groupById]
  )
  const { sidebarRepoHeaderIdsByBucket, repoHeaderIndexBySection, repoHeaderBucketBySection } =
    useMemo(() => indexProjectHeaders(nonHostRows), [nonHostRows])
  const projectGroupHeaderIndexByGroupId = useMemo(
    () => indexById(sidebarProjectGroupHeaderIdsByBucket),
    [sidebarProjectGroupHeaderIdsByBucket]
  )
  const projectGroupHeaderBucketByGroupId = useMemo(
    () => bucketById(sidebarProjectGroupHeaderIdsByBucket),
    [sidebarProjectGroupHeaderIdsByBucket]
  )
  const commitProjectGroupOrder = useCallback(
    (project: Repo, projectGroupId: string | null, order: number, rebalance?: RootProjectDrop) => {
      preview({ kind: 'repo', project, groupId: projectGroupId, order, rebalance }, async () => {
        const moved = await appStoreActions.moveProjectToGroup(project, projectGroupId, order)
        if (!moved || !rebalance) {
          return moved
        }
        return (await saveRootOrder(rebalance, onScrollIntent).catch(() => false)) || 'moved'
      })
    },
    [preview, onScrollIntent]
  )
  const commitProjectGroupHeaderOrder = useCallback(
    (orderedIds: readonly string[], draggedId: string) => {
      const updates = getProjectGroupTabOrderUpdates(orderedIds, draggedId, groupById)
      onScrollIntent()
      const ranks = new Map(
        updates.map(({ groupId, tabOrder }) => [
          groupId,
          { tabOrder, ownerHostId: projectGroupOwnerHostIdByGroupId.get(groupId) }
        ])
      )
      preview({ kind: 'group', ranks }, async () => {
        const results = await Promise.allSettled(
          [...ranks].map(([groupId, { tabOrder, ownerHostId }]) => {
            const owner = { hostId: ownerHostId ?? undefined }
            return appStoreActions.updateProjectGroup(groupId, { tabOrder }, owner)
          })
        )
        return results.every((result) => result.status === 'fulfilled' && result.value)
      })
    },
    [groupById, projectGroupOwnerHostIdByGroupId, onScrollIntent, preview]
  )
  const commitRootProjectOrder = useCallback(
    (visibleKeys: readonly string[], draggedKey: string, dropIndex: number) => {
      const drop = { visibleKeys, draggedKey, dropIndex }
      preview({ kind: 'root', drop }, () => saveRootOrder(drop, onScrollIntent))
    },
    [onScrollIntent, preview]
  )
  const repoDrag = useRepoHeaderDrag({
    canReorder: canReorderRepoHeaders,
    orderedRepoIds: allRepoIds,
    sidebarRepoHeaderIdsByBucket,
    getLiveRepos: readLiveRepos,
    getLiveGroups: readLiveGroups,
    usesProjectGroupOrdering: hasProjectGroups,
    onCommitRepoOrder: commitRepoReorder,
    onCommitProjectGroupOrder: commitProjectGroupOrder,
    rootProjectHeaderKeys,
    onCommitRootProjectOrder: commitRootProjectOrder,
    getScrollContainer: () => scrollRef.current
  })
  const projectGroupDrag = useProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket,
    projectGroupById: groupById,
    onCommitHeaderOrder: commitProjectGroupHeaderOrder,
    ...projectGroupWindowDrop,
    rootProjectHeaderKeys,
    onCommitRootProjectOrder: commitRootProjectOrder,
    getScrollContainer: () => scrollRef.current
  })
  const repoHeaderSectionEndBySection = useMemo(
    () =>
      getRepoHeaderSectionEndBySection({
        rows: renderRows,
        firstHeaderIndex
      }),
    [firstHeaderIndex, renderRows]
  )
  const projectGroupHeaderSectionEndByGroupId = useMemo(
    () =>
      getProjectGroupHeaderSectionEndByGroupId({
        rows: renderRows,
        firstHeaderIndex
      }),
    [firstHeaderIndex, renderRows]
  )

  const rootProjectHeaderSectionEndByKey = useMemo(
    () =>
      hasProjectGroups
        ? getRootProjectHeaderSectionEndByKey(renderRows, firstHeaderIndex)
        : EMPTY_INDEX_MAP,
    [hasProjectGroups, renderRows, firstHeaderIndex]
  )

  return {
    rootProjectHeaderCountByOccurrenceKey,
    rootProjectHeaderSectionEndByKey,
    canReorderRepoHeaders,
    canReorderProjectGroupHeaders,
    rootProjectHeaderKeys,
    orderedHostIds,
    hostDrag,
    repoDrag,
    projectGroupDrag: {
      state: projectGroupDrag.state,
      onHandlePointerDown: projectGroupDrag.onHandlePointerDown
    },
    sidebarRepoHeaderIdsByBucket,
    sidebarProjectGroupHeaderIdsByBucket,
    repoHeaderIndexBySection,
    repoHeaderBucketBySection,
    projectGroupHeaderIndexByGroupId,
    projectGroupHeaderBucketByGroupId,
    repoHeaderSectionEndBySection,
    projectGroupHeaderSectionEndByGroupId
  }
}
