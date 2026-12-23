import type { JSX } from 'react'
import { LayoutGrid } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  addWorkspaceToGridViewAndShow,
  removeWorkspaceFromGridViewKeepingFocus
} from '@/lib/workspace/grid-view/workspace-grid-view-actions'
import {
  isWorkspaceGridViewFull,
  resolveGridViewRowMembership,
  WORKSPACE_GRID_VIEW_MAX_MEMBERS
} from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  GRID_VIEW_CATALOG_FIELDS,
  isKnownGridViewWorkspace
} from '@/store/slices/workspace-grid-view/workspace-grid-view'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function WorkspaceGridViewMenuItems({
  workspaceId,
  executionHostId,
  disabled
}: {
  workspaceId: string
  /** The row's host: ids repeat across hosts, so the cell shows the copy the user picked. */
  executionHostId?: ExecutionHostId
  disabled: boolean
}): JSX.Element {
  const t = useTranslate()
  const membership = useAppStoreFields(
    ['workspaceGridViewMemberIds', 'workspaceGridViewHostIdById'],
    (state) =>
      resolveGridViewRowMembership(
        state.workspaceGridViewMemberIds,
        state.workspaceGridViewHostIdById,
        workspaceId,
        executionHostId
      )
  )
  // Another host's copy reuses its member's cell, so a full grid view does not block it.
  const isFull = useAppStoreFields(
    [...GRID_VIEW_CATALOG_FIELDS, 'workspaceGridViewMemberIds'],
    (state) =>
      membership === 'none' &&
      isWorkspaceGridViewFull(state.workspaceGridViewMemberIds, (memberId) =>
        isKnownGridViewWorkspace(state, memberId)
      )
  )

  if (membership === 'member') {
    return (
      <DropdownMenuItem
        onSelect={() => removeWorkspaceFromGridViewKeepingFocus(workspaceId)}
        disabled={disabled}
      >
        <LayoutGrid className="size-3.5" />
        {t(
          'auto.components.sidebar.WorktreeContextMenu.removeFromGridView',
          'Remove from Grid View'
        )}
      </DropdownMenuItem>
    )
  }
  const addItem = (
    <DropdownMenuItem
      onSelect={() => addWorkspaceToGridViewAndShow(workspaceId, executionHostId)}
      disabled={disabled || isFull}
      className={isFull ? 'data-[disabled]:pointer-events-auto' : undefined}
    >
      <LayoutGrid className="size-3.5" />
      {t('auto.components.sidebar.WorktreeContextMenu.addToGridView', 'Add to Grid View')}
    </DropdownMenuItem>
  )
  if (!isFull) {
    return addItem
  }
  // Why: a full grid only greys the item out, so the hover says why.
  return (
    <Tooltip>
      <TooltipTrigger asChild>{addItem}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[200px]">
        {t(
          'auto.components.sidebar.WorktreeContextMenu.gridViewFull',
          'Grid View holds up to {{maxWorkspaces}} workspaces. Remove one to add another.',
          { maxWorkspaces: WORKSPACE_GRID_VIEW_MAX_MEMBERS }
        )}
      </TooltipContent>
    </Tooltip>
  )
}
