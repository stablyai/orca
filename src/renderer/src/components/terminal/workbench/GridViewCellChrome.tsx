import type React from 'react'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useStore } from 'zustand'
import {
  gridCellHost,
  gridViewStore,
  isWorkspaceLater
} from '@/lib/workspace/grid-view/grid-view-core-store'
import { GridCellLaterButton } from './GridCellLaterButton'
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeMap } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import type { GridViewCellRect } from '@/lib/workspace/grid-view/grid-view-layout'
import { LayoutGrid, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  activateGridCell,
  backToGridView,
  focusGridCell,
  removeGridCell
} from '@/lib/workspace/grid-view/grid-view-activation'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { cn } from '@/lib/class-names'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useGridCellHeaderDrag } from './use-grid-cell-header-drag'
import { focusActiveGridCell } from './focus-active-grid-cell'
import { useGridCellUnread } from './use-grid-cell-unread'

export const GRID_VIEW_CELL_HEADER_PX = 28

// Top-row headers are the window's title-bar row, as tall as the app header so the floating left controls fit.
function headerHeight(rect: GridViewCellRect): string {
  return rect.top === 0 ? 'var(--app-header-height)' : `${GRID_VIEW_CELL_HEADER_PX}px`
}

function percent(fraction: number): string {
  return `${fraction * 100}%`
}

/** The workspace surface sits below its cell header. */
export function gridViewCellBodyStyle(rect: GridViewCellRect): React.CSSProperties {
  return {
    left: percent(rect.left),
    width: percent(rect.width),
    top: `calc(${percent(rect.top)} + ${headerHeight(rect)})`,
    height: `calc(${percent(rect.height)} - ${headerHeight(rect)})`
  }
}

function useWorkspaceTitle(workspaceId: string, path: string): string {
  const worktree = useWorktreeMap().get(workspaceId)
  const repoName = useAppStoreKey(
    'repos',
    (repos) => repos.find((repo) => repo.id === worktree?.repoId)?.displayName
  )
  // A folder workspace is named in its project's own rows: "Project · name".
  const folderTitle = useAppStoreFields(['projectGroups', 'folderWorkspaces'], (state) => {
    const scope = parseWorkspaceKey(workspaceId)
    if (scope?.type !== 'folder') {
      return null
    }
    // Copies of one folder on two hosts can differ in name: take the cell's host's copy.
    const host = gridCellHost(workspaceId)
    const groups = state.projectGroups ?? []
    const copies = (selectFolderWorkspaces(state) ?? []).filter(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    const folder =
      (host && copies.find((entry) => getFolderWorkspaceHostId(entry, groups) === host)) ??
      copies[0]
    if (!folder) {
      return null
    }
    const projects = groups.filter((group) => group.id === folder.projectGroupId)
    const folderHost = getFolderWorkspaceHostId(folder, groups)
    const project =
      projects.find((group) => getRepoExecutionHostId(group) === folderHost) ?? projects[0]
    return [project?.name, folder.name].filter(Boolean).join(' · ')
  })
  if (folderTitle) {
    return folderTitle
  }
  if (!worktree) {
    return path.split(/[\\/]/).findLast(Boolean) ?? path
  }
  const name = worktree.displayName.trim() || worktree.branch.replace(/^refs\/heads\//, '')
  return [repoName, name].filter(Boolean).join(' · ')
}

export function GridViewCellChrome({
  rect,
  path,
  number,
  mode,
  isActive
}: {
  rect: GridViewCellRect
  path: string
  /** Row by row, left to right; null for a workspace shown in focus mode from outside the view. */
  number: number | null
  /** 'focus': the workspace shows alone and the header offers the way back to the view. */
  mode: 'grid' | 'focus'
  isActive: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const title = useWorkspaceTitle(rect.workspaceId, path)
  const inGrid = mode === 'grid'
  const startHeaderDrag = useGridCellHeaderDrag(rect.workspaceId)
  const highlighted = inGrid && isActive
  // Green while any tab of the cell's workspace has unread agent output: a tab is read once it is the
  // shown tab of its group in the active cell, so the active cell stays green for an unread background tab.
  const unread = useGridCellUnread(rect.workspaceId) && inGrid
  // Yellow: tagged "come back later" until the user acts in the cell; green unread wins the header.
  const later = useStore(gridViewStore, (state) => isWorkspaceLater(state, rect.workspaceId))
  const laterShortcut = useOptionalShortcutLabel('gridView.toggleLater')
  const backShortcut = useOptionalShortcutLabel('gridView.toggleFocus')
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const titleBarRow = rect.top === 0
  const atLeftEdge = rect.left === 0
  const atRightEdge = Math.abs(rect.left + rect.width - 1) < 1e-6
  const box: React.CSSProperties = {
    left: percent(rect.left),
    width: percent(rect.width),
    top: percent(rect.top),
    height: percent(rect.height)
  }
  return (
    <>
      <div
        className={cn(
          'absolute flex items-center gap-1.5 border-b border-l border-border px-2 text-xs select-none',
          inGrid && 'cursor-grab',
          unread
            ? 'bg-grid-view-unread/15 font-medium text-foreground'
            : later && inGrid
              ? 'bg-grid-view-later/25 font-medium text-foreground'
              : highlighted || !inGrid
                ? 'bg-accent font-medium text-foreground'
                : 'bg-background text-muted-foreground'
        )}
        style={{ ...box, height: headerHeight(rect) }}
        data-grid-view-cell-header={rect.workspaceId}
        data-current={highlighted ? 'true' : undefined}
        data-unread={unread ? 'true' : undefined}
        data-later={later ? 'true' : undefined}
        onPointerDown={(event) => {
          activateGridCell(rect.workspaceId)
          if (inGrid) {
            startHeaderDrag(event)
          }
        }}
        // A press on the title keeps typing in the cell: focus follows into its terminal or editor.
        onClick={(event) => {
          if (!(event.target instanceof Element && event.target.closest('button'))) {
            focusActiveGridCell()
          }
        }}
        onDoubleClick={
          inGrid
            ? () => {
                focusGridCell(rect.workspaceId)
                focusActiveGridCell()
              }
            : undefined
        }
      >
        {/* Same spacer the top tab strip keeps, so the floating sidebar header (traffic lights, toggle,
            back/forward) sits beside the header, not over it. */}
        {titleBarRow && atLeftEdge && !sidebarOpen ? (
          <div className="-ml-2 w-(--collapsed-sidebar-header-width) shrink-0 self-stretch" />
        ) : null}
        {number !== null ? (
          <button
            type="button"
            className={cn(
              'flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-1 text-3xs font-semibold tabular-nums',
              unread
                ? 'bg-grid-view-unread text-white'
                : later
                  ? 'bg-grid-view-later text-black/80'
                  : highlighted
                    ? 'bg-grid-view-active text-white'
                    : 'bg-muted text-muted-foreground',
              inGrid && 'hover:bg-grid-view-active hover:text-white'
            )}
            data-grid-view-cell-number={number}
            disabled={!inGrid}
            title={inGrid ? t('gridView.cell.focus', 'Show alone') : undefined}
            onClick={() => {
              focusGridCell(rect.workspaceId)
              focusActiveGridCell()
            }}
          >
            {number}
          </button>
        ) : null}
        <span className="min-w-0 truncate">{title}</span>
        {/* The title moves the cell; the empty rest of a top-row header drags the window, like the title bar. */}
        <div
          className={cn('min-w-0 flex-1 self-stretch', titleBarRow && '[-webkit-app-region:drag]')}
        />
        {number !== null ? (
          <GridCellLaterButton
            workspaceId={rect.workspaceId}
            later={later}
            shortcut={laterShortcut}
          />
        ) : null}
        {inGrid ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('gridView.cell.remove', 'Remove from view')}
            title={t('gridView.cell.remove', 'Remove from view')}
            // Removing a cell must not first make it active, or the removal picks the wrong neighbour.
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => removeGridCell(rect.workspaceId)}
            data-grid-view-cell-remove=""
          >
            <X />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              backToGridView()
              focusActiveGridCell()
            }}
            title={withShortcutHint(t('gridView.cell.back', 'Back to view'), backShortcut)}
            data-grid-view-back=""
          >
            <LayoutGrid />
            {t('gridView.cell.back', 'Back to view')}
          </Button>
        )}
        {/* Clear of the window controls (custom chrome on Windows/Linux) and, when it shows, the floating
            right-sidebar toggle. The grid hides the sidebar whatever its setting, so only focus mode with it
            open leaves this corner to the sidebar. */}
        {titleBarRow && atRightEdge && (inGrid || !rightSidebarOpen) ? (
          <div
            className={cn(
              'shrink-0 self-stretch',
              rightSidebarOpen
                ? 'w-(--window-controls-width,0px)'
                : 'w-[calc(32px+var(--window-controls-width,0px))]'
            )}
          />
        ) : null}
      </div>
      {highlighted ? (
        // Above retained panes (z-10) so the selection halo isn't covered by cell content.
        <div
          className="pointer-events-none absolute z-20 ring-2 ring-inset ring-grid-view-active"
          style={box}
          aria-hidden
        />
      ) : null}
    </>
  )
}
