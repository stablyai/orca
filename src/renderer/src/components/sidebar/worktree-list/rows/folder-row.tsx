import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'

import {
  type FolderWorkspacePathStatus,
  isConfirmedStaleFolderPathStatus
} from '../../../../../../shared/folder-workspaces/folder-workspace-path-status'
import {
  getFolderWorkspaceWorktree,
  getFolderWorkspaceHostIdentity
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import { FolderWorkspaceTopicCard, hasDefaultFolderWorkspaceName } from './folder-workspace-topic'
import { showsProjectChats } from '#shared/sidebar-list/project-tree-settings'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { getVirtualRowTransform } from '../viewport/virtual-rows'
import {
  getFolderWorkspaceRowGeometry,
  getLineageChildrenInlineStyle,
  LINEAGE_CHILDREN_INLINE_OFFSET
} from './indentation'
import type { LineageToggleHandler } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import { getFolderWorkspaceCardPrDisplay } from '../../workspace-card/review/folder-workspace-card-pr-display'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import type { WorktreeItemRowContext } from './item-row'
import {
  isPinnedWorktreeRow,
  workspaceRowKey,
  type FolderWorkspaceItemRow
} from '../listing/renderable-rows'
import type { LineageRowFrame } from '../listing/lineage-row-projection'
import { forwardOptionPressToCardSurface, getWorktreeOptionId } from './option-dom'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { getSidebarWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'

export type FolderWorkspaceRowContext = {
  groupBy: WorktreeGroupBy
  newCardStyle: boolean
  settings: AppState['settings']
  ownershipIndex: WindowOwnershipLookup
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: AppState['activeWorkspaceExecutionHostId']
  currentWorktreeId: string | null
  selectedWorktreeIds: ReadonlySet<string>
  repoMap: Map<string, Repo>
  worktreeMap: Map<string, Worktree>
  /** selectSidebarChildrenByParentIdentity */
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  prCache: AppState['prCache'] | null
  hostedReviewCache: AppState['hostedReviewCache'] | null
  getCachedFolderWorkspacePathStatus: (request: {
    scope: 'folder-workspace'
    folderWorkspaceId: string
  }) => FolderWorkspacePathStatus | null
  onSelectionGesture: (event: React.MouseEvent<HTMLElement>, worktree: Worktree) => boolean
  onContextMenuSelect: (
    event: React.MouseEvent<HTMLElement>,
    worktree: Worktree
  ) => readonly Worktree[]
  onImmediateActivate: (worktreeId: string, rowKey: string | undefined) => void
  onRowClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onRowPointerDown: (
    event: React.PointerEvent<HTMLDivElement>,
    worktree: Worktree,
    rowKey: string
  ) => void
} & Pick<
  WorktreeItemRowContext,
  'getActiveSurfaceVariant' | 'worktreeDragState' | 'nativeLineageDropTargetIdentity'
>

/** The folder's own nested workspaces: its disclosure, and their cards when shown inline. */
export type FolderRowLineage = {
  onToggle: LineageToggleHandler | undefined
  children?: React.ReactNode
  childIsActive?: boolean
}

/** Without `vItem`, the option sits inside a lineage group's frame instead of owning one. */
export function renderFolderWorkspaceOption(args: {
  ctx: FolderWorkspaceRowContext
  row: FolderWorkspaceItemRow
  vItem?: VirtualItem
  frame?: LineageRowFrame
  measureVirtualRowElement?: (element: HTMLDivElement | null) => void
  lineage?: FolderRowLineage
}): React.JSX.Element {
  const { ctx, row, vItem, lineage, frame } = args
  const folderWorktree = getFolderWorkspaceWorktree(row.folderWorkspace)
  const folderWorktreeIdentity = getWorktreeHostIdentity(folderWorktree)
  const projectTree = showsProjectChats(ctx.settings, ctx.groupBy)
  const FolderCard =
    projectTree && hasDefaultFolderWorkspaceName(row.folderWorkspace.name, row.projectGroup.name)
      ? FolderWorkspaceTopicCard
      : WorktreeCard
  const rowKey = workspaceRowKey(row)
  const pinned = isPinnedWorktreeRow(row)
  const windowMarkerOwnerKey = getSidebarWorkspaceMarkerWindowKey(
    folderWorktree.id,
    folderWorktree.hostId,
    ctx.ownershipIndex
  )
  const isWindowMarker = windowMarkerOwnerKey !== null
  const windowMarkerLabel = windowMarkerOwnerKey
    ? formatWindowLabel(windowMarkerOwnerKey, ctx.ownershipIndex.snapshot)
    : null
  const isActiveWorktree =
    !isWindowMarker &&
    isActiveSidebarWorkspace(folderWorktree, {
      worktreeId: ctx.activeWorktreeId,
      hostId: ctx.activeWorkspaceExecutionHostId ?? null
    })
  const pathStatus = ctx.getCachedFolderWorkspacePathStatus({
    scope: 'folder-workspace',
    folderWorkspaceId: row.folderWorkspace.id
  })
  const activationDisabled =
    pathStatus?.exists === false &&
    (isConfirmedStaleFolderPathStatus(pathStatus) || pathStatus.reason === 'ambiguous-connection')
  const folderPrDisplay = getFolderWorkspaceCardPrDisplay({
    folderIdentity: getFolderWorkspaceHostIdentity(row.folderWorkspace),
    childrenByParentIdentity: ctx.childrenByParentIdentity,
    repoMap: ctx.repoMap,
    hostedReviewCache: ctx.hostedReviewCache,
    prCache: ctx.prCache,
    settings: ctx.settings
  })
  const geometry = getFolderWorkspaceRowGeometry({
    experimentalNewWorktreeCardStyle: ctx.newCardStyle,
    isFolderBackedWorkspaceChild:
      !pinned && ctx.groupBy === 'repo' && row.projectGroup.createdFrom === 'folder-scan',
    isGrouped: ctx.groupBy !== 'none',
    groupDepth: row.groupDepth,
    lineageDepth: row.depth
  })
  const surfaceInset = frame?.left ?? geometry.surfaceInset
  const cardContentIndent = frame?.contentIndent ?? geometry.cardContentIndent
  return (
    <div
      key={vItem?.key ?? row.key}
      id={getWorktreeOptionId(rowKey)}
      role="option"
      aria-selected={ctx.selectedWorktreeIds.has(folderWorktreeIdentity)}
      aria-current={isActiveWorktree ? 'page' : undefined}
      data-worktree-id={folderWorktree.id}
      data-worktree-host-identity={folderWorktreeIdentity}
      data-worktree-row-key={rowKey}
      data-worktree-window-marker={isWindowMarker ? 'true' : undefined}
      data-worktree-lineage-drop-row=""
      {...(vItem
        ? {
            'data-worktree-virtual-row': true,
            'data-worktree-virtual-row-key': String(vItem.key),
            'data-worktree-virtual-row-start': vItem.start,
            'data-index': vItem.index,
            ref: args.measureVirtualRowElement,
            className: 'absolute left-0 right-0 top-0',
            style: { transform: getVirtualRowTransform(vItem.start) }
          }
        : { className: 'relative' })}
      onClick={forwardOptionPressToCardSurface}
      onClickCapture={ctx.onRowClickCapture}
      onPointerDown={(event) => ctx.onRowPointerDown(event, folderWorktree, rowKey)}
    >
      <div className="relative" style={{ paddingLeft: surfaceInset, paddingRight: frame?.right }}>
        <FolderCard
          worktree={folderWorktree}
          repo={undefined}
          offlineMarkInHeader={
            !pinned &&
            ctx.groupBy === 'repo' &&
            row.projectGroup.parentPath !== null &&
            isPathInsideOrEqual(row.projectGroup.parentPath, row.folderWorkspace.folderPath)
          }
          isActive={isActiveWorktree}
          isMultiSelected={ctx.selectedWorktreeIds.has(folderWorktreeIdentity)}
          // A child-active folder looks active without the active card's side effects.
          isActiveSurface={!isWindowMarker && (lineage?.childIsActive === true || isActiveWorktree)}
          isCurrentWorktree={!isWindowMarker && ctx.currentWorktreeId === folderWorktree.id}
          windowMarkerLabel={windowMarkerLabel}
          windowMarkerOwnerKey={windowMarkerOwnerKey}
          contentIndent={cardContentIndent}
          flushSurface
          compactLine={projectTree}
          nativeDragEnabled={false}
          onImmediateActivate={activationDisabled ? undefined : ctx.onImmediateActivate}
          activationRowKey={rowKey}
          renameRowKey={rowKey}
          inPinnedSection={pinned}
          pinnedFolderGroupName={pinned ? row.projectGroup.name : undefined}
          activeSurfaceVariant={isActiveWorktree ? ctx.getActiveSurfaceVariant(row) : 'primary'}
          onSelectionGesture={ctx.onSelectionGesture}
          onContextMenuSelect={ctx.onContextMenuSelect}
          statusPrDisplay={folderPrDisplay}
          hostContextLabel={row.hostContextLabel}
          lineageChildCount={row.lineageChildCount}
          lineageChildRefs={row.lineageChildRefs}
          lineageDescendantIdentities={row.lineageDescendantIdentities}
          lineageCollapsed={row.lineageCollapsed}
          lineageChildren={lineage?.children}
          lineageChildrenStyle={
            lineage?.children
              ? getLineageChildrenInlineStyle(LINEAGE_CHILDREN_INLINE_OFFSET)
              : undefined
          }
          onLineageToggle={lineage?.onToggle}
          isLineageDropTarget={Boolean(
            ctx.worktreeDragState.draggingWorktreeId &&
            (ctx.worktreeDragState.lineageDropTargetIdentity === folderWorktreeIdentity ||
              ctx.nativeLineageDropTargetIdentity === folderWorktreeIdentity)
          )}
        />
        <div
          className="pointer-events-auto absolute right-3 top-1.5"
          style={frame ? { right: frame.right + 12 } : undefined}
        >
          <FolderPathStatusIndicator status={pathStatus} />
        </div>
      </div>
    </div>
  )
}
