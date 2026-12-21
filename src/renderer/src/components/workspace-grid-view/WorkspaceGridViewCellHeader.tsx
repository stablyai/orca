import { X } from 'lucide-react'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { findIndexedFolderWorkspaceOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '../../store/types'
import { getTabRootStateClasses } from '../tab-bar/strip/drop-indicator'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { removeWorkspaceFromGridViewKeepingFocus } from '@/lib/workspace/grid-view/workspace-grid-view-actions'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  GRID_VIEW_CATALOG_FIELDS,
  type GridViewCatalogState
} from '@/store/slices/workspace-grid-view/workspace-grid-view'
import { WORKSPACE_GRID_VIEW_CELL_ACTION_ATTR } from './workspace-grid-view-cell-frame'

// Why the tab-strip look: the focused cell reads like the focused tab, with the same tint and bar.
const FOCUSED_CELL_INDICATOR_CLASSES =
  'pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-foreground'

// Ids repeat across hosts (STA-4343): the cell's own host names it first, then any row as before.
function findCellWorktree(
  state: GridViewCatalogState,
  workspaceId: string,
  hostId: ExecutionHostId | undefined
) {
  return (
    (hostId ? findKnownWorktreeById(state, workspaceId, hostId) : undefined) ??
    findKnownWorktreeById(state, workspaceId)
  )
}

function selectWorkspaceGridViewCellTitle(
  state: GridViewCatalogState,
  workspaceId: string,
  workspacePath: string,
  hostId: ExecutionHostId | undefined
): string {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folders = selectFolderWorkspaces(state)
    const folder =
      (hostId ? findIndexedFolderWorkspaceOwner(folders, scope.folderWorkspaceId, hostId) : null) ??
      folders.find((row) => row.id === scope.folderWorkspaceId)
    return folder?.name.trim() || basename(workspacePath)
  }
  const worktree = findCellWorktree(state, workspaceId, hostId)
  return (worktree ? resolveWorktreeDisplayName(worktree) : '') || basename(workspacePath)
}

function selectWorkspaceGridViewCellRepoName(
  state: Omit<GridViewCatalogState, 'repos'> & Pick<AppState, 'repos'>,
  workspaceId: string,
  hostId: ExecutionHostId | undefined
): string | null {
  if (parseWorkspaceKey(workspaceId)?.type === 'folder') {
    return null
  }
  const repoId = findCellWorktree(state, workspaceId, hostId)?.repoId
  const repos = state.repos.filter((repo) => repo.id === repoId)
  const repo = repos.find((row) => getRepoExecutionHostId(row) === hostId) ?? repos[0]
  return repo?.displayName ?? null
}

/** A cell's title and project, plus the name its controls announce. */
export function useWorkspaceGridViewCellName(
  workspaceId: string,
  workspacePath: string
): { title: string; repoName: string | null; spokenName: string } {
  const t = useTranslate()
  const hostId = useAppStoreKey('workspaceGridViewHostIdById', (hosts) => hosts[workspaceId])
  const title = useAppStoreFields(GRID_VIEW_CATALOG_FIELDS, (state) =>
    selectWorkspaceGridViewCellTitle(state, workspaceId, workspacePath, hostId)
  )
  const repoName = useAppStoreFields(GRID_VIEW_CATALOG_FIELDS, (state) =>
    selectWorkspaceGridViewCellRepoName(state, workspaceId, hostId)
  )
  // Why the project: two projects' `main` branches would otherwise announce the same name.
  const spokenName = repoName
    ? t(
        'auto.components.workspace-grid-view.WorkspaceGridViewCellHeader.cellNameWithProject',
        '{{workspaceName}} ({{projectName}})',
        { workspaceName: title, projectName: repoName }
      )
    : title
  return { title, repoName, spokenName }
}

export function WorkspaceGridViewCellHeader({
  workspaceId,
  workspacePath,
  isFocused,
  windowCorners
}: {
  workspaceId: string
  workspacePath: string
  isFocused: boolean
  /** Corners where the floating sidebar toggles and window controls overlay this header. */
  windowCorners: { topLeft: boolean; topRight: boolean }
}): React.JSX.Element {
  const t = useTranslate()
  const { title, repoName, spokenName } = useWorkspaceGridViewCellName(workspaceId, workspacePath)
  const clearsLeftCorner = useAppStoreKey('sidebarOpen', (open) => windowCorners.topLeft && !open)
  const clearsRightCorner = useAppStoreKey(
    'rightSidebarOpen',
    (open) => windowCorners.topRight && !open
  )
  const removeLabel = t(
    'auto.components.workspace-grid-view.WorkspaceGridViewCellHeader.removeFromGridView',
    'Remove from Grid View'
  )
  // Why name the workspace: every cell has a remove button, so the bare action is ambiguous.
  const removeAccessibleName = t(
    'auto.components.workspace-grid-view.WorkspaceGridViewCellHeader.removeNamedFromGridView',
    'Remove from Grid View: {{workspaceName}}',
    { workspaceName: spokenName }
  )

  return (
    <div
      data-workspace-grid-view-cell-header=""
      data-current={isFocused ? 'true' : undefined}
      className={cn(
        'absolute inset-x-0 top-0 flex h-7 items-center gap-1.5 border-b border-border px-2 text-xs',
        getTabRootStateClasses(isFocused)
      )}
    >
      {isFocused ? <span className={FOCUSED_CELL_INDICATOR_CLASSES} aria-hidden /> : null}
      {/* Why: same clearance the top tab row reserves, so the title and × stay out from under the
          collapsed sidebar toggle, the explorer toggle, and Windows/Linux window controls. */}
      {clearsLeftCorner ? (
        <div className="shrink-0" style={{ width: 'var(--collapsed-sidebar-header-width)' }} />
      ) : null}
      <span className="min-w-0 truncate font-medium">{title}</span>
      {repoName ? <span className="min-w-0 truncate text-muted-foreground">{repoName}</span> : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto shrink-0"
            aria-label={removeAccessibleName}
            {...{ [WORKSPACE_GRID_VIEW_CELL_ACTION_ATTR]: 'remove' }}
            onClick={() => removeWorkspaceFromGridViewKeepingFocus(workspaceId)}
          >
            <X className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {removeLabel}
        </TooltipContent>
      </Tooltip>
      {clearsRightCorner ? (
        <div
          className="shrink-0"
          style={{ width: 'calc(40px + var(--window-controls-width, 0px))' }}
        />
      ) : null}
    </div>
  )
}
