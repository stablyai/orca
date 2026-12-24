import React from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectDrawsWorktreeCardV2 } from '@/store/appearance/worktree-card-style'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { EMPTY_WINDOW_OWNERSHIP_LOOKUP } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { createLineageToggleHandlerCache } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import { buildLineageRowProjection } from '../listing/lineage-row-projection'
import type { WorktreeItemRow } from '../listing/renderable-rows'
import { renderWorktreeItemRow, type WorktreeItemRowContext } from './item-row'
import { LineageGuides } from './lineage-guides'

const noop = (): void => {}
const rowContext: Omit<WorktreeItemRowContext, 'settings' | 'getLineageToggleHandler'> = {
  defaultHostId: LOCAL_EXECUTION_HOST_ID,
  ownershipIndex: EMPTY_WINDOW_OWNERSHIP_LOOKUP,
  groupBy: 'repo',
  multipleProjects: false,
  projectGroups: [],
  projectActions: {
    getWorktreeVisibilityDefaults: () => undefined,
    onOpenRepoSettings: noop,
    onOpenWorktreeVisibility: noop,
    onCreateGroupFromRepo: noop,
    onMoveProjectToGroup: noop,
    onRemoveProjectFromGroup: noop,
    onRemoveProject: noop,
    onCreateForRepo: noop
  },
  groupKeyByRowKey: new Map(),
  agentSendTargetWorktreeId: null,
  worktreeDragState: {
    draggingWorktreeId: null,
    sourceGroupKey: null,
    dropIndex: null,
    dropIndicatorY: null,
    previewOffsetsByWorktreeId: new Map(),
    pointerY: null,
    lineageDropTargetIdentity: null
  },
  nativeLineageDropTargetIdentity: null,
  activeWorktreeId: null,
  activeWorkspaceExecutionHostId: null,
  currentWorktreeId: null,
  highlightedRevealRowKey: null,
  selectedWorktreeIds: new Set(),
  selectedWorktrees: [],
  getActiveSurfaceVariant: () => 'primary',
  onSelectionGesture: () => false,
  onContextMenuSelect: () => [],
  onImmediateActivate: noop,
  onRowClickCapture: noop,
  onRowPointerDown: noop
}

export function LineageGuidesFixturePreview({
  rows,
  newCardStyle,
  onToggleGroup
}: {
  rows: readonly WorktreeItemRow[]
  newCardStyle: boolean
  onToggleGroup?: (key: string) => void
}): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const v2 = useAppStore(selectDrawsWorktreeCardV2) && newCardStyle
  const ctx: WorktreeItemRowContext = {
    ...rowContext,
    settings,
    getLineageToggleHandler: onToggleGroup
      ? createLineageToggleHandlerCache(onToggleGroup)
      : () => noop
  }
  const projection = buildLineageRowProjection(
    rows,
    ctx.groupBy,
    newCardStyle,
    newCardStyle && !v2,
    {
      v2
    }
  )
  return (
    <div className="bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
      {rows.map((row, index) => {
        const frame = projection.frames[index]
        return (
          <div
            key={row.rowKey}
            className="relative"
            data-worktree-lineage-row={frame.guides ? '' : undefined}
            style={{
              paddingTop: frame.before,
              paddingBottom: frame.closing + frame.after
            }}
          >
            {frame.guides && (
              <LineageGuides guides={frame.guides} before={frame.before} hidden={false} />
            )}
            <div className="relative">{renderWorktreeItemRow(ctx, row, frame)}</div>
          </div>
        )
      })}
    </div>
  )
}
