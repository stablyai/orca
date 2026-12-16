import React from 'react'
import { useStore } from 'zustand'
import { Flag } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { gridViewStore, isWorkspaceLater } from '@/lib/workspace/grid-view/grid-view-core-store'
import { layoutGridView, numberGridViewCells } from '@/lib/workspace/grid-view/grid-view-layout'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import type { GridViewColumns } from '@/lib/workspace/grid-view/grid-view-layout'
import { useGridCellUnreadWhen } from '@/components/terminal/workbench/use-grid-cell-unread'
import {
  onlyFolderWorkspaceKeyOfProjectGroup,
  onlyWorkspaceIdOfRepoOnHost
} from '@/lib/workspace/grid-view/grid-view-sidebar-drag'

/**
 * A sidebar row's grid cell: its number (as in the cell header and ⌥⌘1–9), the badge colour, and
 * whether it is the active cell (its row then carries the cell's blue frame).
 */
export type SidebarGridCellMark = {
  number: number
  tone: 'active' | 'unread' | 'later' | 'plain'
  active: boolean
}

/**
 * While a grid view exists (shown, or in focus mode) a workspace that is one of its cells is marked:
 * green while any of its tabs has unread agent output (the active cell too, for a background tab),
 * else blue for the active workspace, else plain.
 */
export function sidebarGridCellMark(input: {
  gridViewAvailable: boolean
  columns: GridViewColumns
  activeWorkspaceId: string | null
  workspaceId: string
  unread: boolean
  /** Tagged "come back later"; unread green still wins the badge, as it wins the cell header. */
  later?: boolean
  /** The sidebar row's host, and the host the cell was added from: a twin on another host is no cell. */
  rowHost?: string
  cellHost?: string
}): SidebarGridCellMark | null {
  if (!input.gridViewAvailable || input.columns.length === 0) {
    return null
  }
  if (input.rowHost && input.cellHost && input.rowHost !== input.cellHost) {
    return null
  }
  const number = numberGridViewCells(layoutGridView(input.columns)).get(input.workspaceId)
  if (number === undefined) {
    return null
  }
  const active = input.workspaceId === input.activeWorkspaceId
  const tone = input.unread ? 'unread' : input.later ? 'later' : active ? 'active' : 'plain'
  return { number, tone, active }
}

export function useSidebarGridCellMark(
  workspaceId: string | null,
  rowHost?: string
): SidebarGridCellMark | null {
  const gridViewAvailable = useCanUseGridView()
  const columns = useStore(gridViewStore, (state) => state.columns)
  const cellHost = useStore(gridViewStore, (state) =>
    workspaceId === null ? undefined : state.hostByWorkspaceId[workspaceId]
  )
  const later = useStore(gridViewStore, (state) =>
    workspaceId === null ? false : state.laterByWorkspaceId[workspaceId] === true
  )
  const activeWorkspaceId = useAppStoreKey('activeWorktreeId')
  const isCell = workspaceId !== null && columns.some((column) => column.includes(workspaceId))
  const unread = useGridCellUnreadWhen(isCell, workspaceId)
  return React.useMemo(
    () =>
      workspaceId === null
        ? null
        : sidebarGridCellMark({
            gridViewAvailable,
            columns,
            activeWorkspaceId,
            workspaceId,
            unread,
            later,
            rowHost,
            cellHost
          }),
    [gridViewAvailable, columns, activeWorkspaceId, workspaceId, unread, later, rowHost, cellHost]
  )
}

/** The cell header's number badge, in the sidebar. */
export function SidebarGridCellBadge({
  mark
}: {
  mark: SidebarGridCellMark | null
}): React.JSX.Element | null {
  if (!mark) {
    return null
  }
  return (
    <span
      className={cn(
        'flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-1 text-3xs font-semibold tabular-nums',
        mark.tone === 'active'
          ? 'bg-grid-view-active text-white'
          : mark.tone === 'unread'
            ? 'bg-grid-view-unread text-white'
            : mark.tone === 'later'
              ? 'bg-grid-view-later text-black/80'
              : // The sidebar is already muted: an edge keeps the plain badge visible on it.
                'bg-muted text-muted-foreground ring-1 ring-inset ring-border'
      )}
      data-sidebar-grid-cell={mark.number}
      data-sidebar-grid-cell-tone={mark.tone}
    >
      {mark.number}
    </span>
  )
}

/** A yellow flag on a sidebar row whose workspace is tagged "come back later", in the grid or not. */
export function SidebarLaterFlag({
  workspaceId
}: {
  workspaceId: string | null
}): React.JSX.Element | null {
  const available = useCanUseGridView()
  const later = useStore(
    gridViewStore,
    (state) => workspaceId !== null && isWorkspaceLater(state, workspaceId)
  )
  if (!available || !later) {
    return null
  }
  return (
    <Flag
      aria-hidden
      className="size-3 shrink-0 fill-grid-view-later text-grid-view-later"
      data-sidebar-later="true"
    />
  )
}

/**
 * A project header standing for its only workspace (on that header's host) shows that cell's badge:
 * a repo header, or a folder project's header.
 */
export function ProjectHeaderGridCellBadge({
  row,
  groupBy
}: {
  row: Pick<GroupHeaderRow, 'repo' | 'projectGroup'>
  groupBy: string
}): React.JSX.Element | null {
  const { repo, projectGroup } = row
  const hostId = repo
    ? getRepoExecutionHostId(repo)
    : projectGroup && 'createdFrom' in projectGroup
      ? getRepoExecutionHostId(projectGroup)
      : undefined
  const workspaceId = useAppStoreFields(
    ['worktreesByRepo', 'folderWorkspaces', 'projectGroups'],
    (state) => {
      if (groupBy !== 'repo') {
        return null
      }
      if (repo) {
        return onlyWorkspaceIdOfRepoOnHost(state, repo)
      }
      if (typeof projectGroup?.id !== 'string') {
        return null
      }
      // A header for one host's copy of the group counts only that host's workspaces.
      return onlyFolderWorkspaceKeyOfProjectGroup(state, projectGroup.id, hostId)
    }
  )
  return (
    <>
      <SidebarGridCellBadge mark={useSidebarGridCellMark(workspaceId, hostId)} />
      <SidebarLaterFlag workspaceId={workspaceId} />
    </>
  )
}
