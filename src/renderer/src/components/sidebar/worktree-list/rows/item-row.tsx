import React from 'react'
import { cn } from '@/lib/class-names'
import type { AppState } from '@/store/types'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import { MergedProjectContext } from '../../workspace-card/identity/MergedProjectTitle'
import type { MergedProjectRow } from './merged-project-row'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import type { ActiveSurfaceVariant } from '../../workspace-card/controller/worktree-card-model'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { LineageToggleHandler } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import type { LineageRowFrame } from '../listing/lineage-row-projection'
import type { WorkspaceItemRow, WorktreeItemRow } from '../listing/renderable-rows'
import { forwardOptionPressToCardSurface, getWorktreeOptionId } from './option-dom'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { getSidebarWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import type { WorktreeRowDragState } from '../drag/row-state'

export type WorktreeItemRowContext = {
  settings: AppState['settings']
  defaultHostId: ExecutionHostId
  ownershipIndex: WindowOwnershipLookup
  groupBy: WorktreeGroupBy
  multipleProjects: boolean
  groupKeyByRowKey: ReadonlyMap<string, string>
  agentSendTargetWorktreeId: string | null
  worktreeDragState: WorktreeRowDragState
  nativeLineageDropTargetIdentity: string | null
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  currentWorktreeId: string | null
  /** The start page is the tab in front, so the open workspace's card is not drawn as current. */
  startPageFocused: boolean
  highlightedRevealRowKey: string | null
  selectedWorktreeIds: ReadonlySet<string>
  selectedWorktrees: readonly Worktree[]
  getActiveSurfaceVariant: (row: WorkspaceItemRow) => ActiveSurfaceVariant
  getLineageToggleHandler: (groupKey: string) => LineageToggleHandler
  onSelectionGesture: (event: React.MouseEvent<HTMLElement>, worktree: Worktree) => boolean
  onWorktreeCardClick?: () => void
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
}

export function renderWorktreeItemRow(
  ctx: WorktreeItemRowContext,
  itemRow: WorktreeItemRow,
  frame: LineageRowFrame,
  forceActiveSurface = false,
  /** The project copy the heading above stands for. */
  headingRepo?: Repo,
  project?: MergedProjectRow
): React.JSX.Element {
  const { left: surfaceInset, right, contentIndent: cardContentIndent } = frame
  const groupedByProject = ctx.groupBy === 'repo' && itemRow.sectionKey !== PINNED_GROUP_KEY
  const worktreeIdentity = getWorktreeHostIdentity(itemRow.worktree)
  const isLineageDropTarget =
    ctx.worktreeDragState.draggingWorktreeId &&
    (ctx.worktreeDragState.lineageDropTargetIdentity === worktreeIdentity ||
      ctx.nativeLineageDropTargetIdentity === worktreeIdentity)
  const resolvedHostId = getWorktreeExecutionHostId(
    itemRow.worktree,
    itemRow.repo,
    ctx.defaultHostId
  )
  const windowMarkerOwnerKey = getSidebarWorkspaceMarkerWindowKey(
    itemRow.worktree.id,
    resolvedHostId,
    ctx.ownershipIndex
  )
  const isWindowMarker = windowMarkerOwnerKey !== null
  const windowMarkerLabel = windowMarkerOwnerKey
    ? formatWindowLabel(windowMarkerOwnerKey, ctx.ownershipIndex.snapshot)
    : null
  // A marker row is owned by another window; never highlight it as locally active (even when a nested child is active).
  const isActiveWorktree =
    !isWindowMarker &&
    isActiveSidebarWorkspace(itemRow.worktree, {
      worktreeId: ctx.activeWorktreeId,
      hostId: ctx.activeWorkspaceExecutionHostId ?? null
    })
  const isInFront = isActiveWorktree && !ctx.startPageFocused
  const isMultiSelected = ctx.selectedWorktreeIds.has(worktreeIdentity)
  const card = (
    <WorktreeCard
      worktree={itemRow.worktree}
      repo={itemRow.repo}
      isActive={isActiveWorktree}
      isCurrentWorktree={!isWindowMarker && ctx.currentWorktreeId === itemRow.worktree.id}
      // Why: a child-active parent should look active without the active-card side effects (e.g. SSH reconnect UI).
      isActiveSurface={!isWindowMarker && (forceActiveSurface || isInFront)}
      activeSurfaceVariant={isActiveWorktree ? ctx.getActiveSurfaceVariant(itemRow) : 'primary'}
      windowMarkerLabel={windowMarkerLabel}
      windowMarkerOwnerKey={windowMarkerOwnerKey}
      isMultiSelected={isMultiSelected}
      revealHighlight={ctx.highlightedRevealRowKey === itemRow.rowKey}
      revealHighlightTone={ctx.agentSendTargetWorktreeId === itemRow.worktree.id ? 'ai' : 'default'}
      // Only selected rows act on the selection; passing it to the rest would re-render every card per click.
      selectedWorktrees={isMultiSelected ? ctx.selectedWorktrees : undefined}
      nativeDragEnabled={false}
      isLineageDropTarget={Boolean(isLineageDropTarget)}
      contentIndent={cardContentIndent}
      flushSurface
      activationRowKey={itemRow.rowKey}
      onImmediateActivate={ctx.onImmediateActivate}
      onSelectionGesture={ctx.onSelectionGesture}
      onWorktreeCardClick={ctx.onWorktreeCardClick}
      onContextMenuSelect={ctx.onContextMenuSelect}
      hideRepoBadge={groupedByProject && !itemRow.showProjectName}
      offlineMarkInHeader={
        groupedByProject && !itemRow.showProjectName && headingRepo?.id === itemRow.worktree.repoId
      }
      // Why: pinned worktrees mix repos; cross-repo children opt into the existing project-name badge.
      hostContextLabel={itemRow.hostContextLabel ?? project?.hostLabel}
      projectLabel={project?.label}
      showProjectName={itemRow.showProjectName}
      showProjectNameBadge={!groupedByProject && ctx.multipleProjects}
      inPinnedSection={itemRow.sectionKey === PINNED_GROUP_KEY}
      renameRowKey={itemRow.rowKey}
      lineageChildCount={itemRow.lineageChildCount}
      lineageChildRefs={itemRow.lineageChildRefs}
      lineageCollapsed={itemRow.lineageCollapsed}
      lineageDescendantIdentities={itemRow.lineageDescendantIdentities}
      onLineageToggle={
        itemRow.lineageGroupKey ? ctx.getLineageToggleHandler(itemRow.lineageGroupKey) : undefined
      }
    />
  )
  return (
    <div
      key={itemRow.rowKey}
      id={getWorktreeOptionId(itemRow.rowKey)}
      role="option"
      aria-selected={isMultiSelected}
      aria-current={isInFront ? 'page' : undefined}
      data-worktree-id={itemRow.worktree.id}
      data-worktree-host-identity={worktreeIdentity}
      data-worktree-row-key={itemRow.rowKey}
      data-worktree-section-key={itemRow.sectionKey}
      data-worktree-window-marker={isWindowMarker ? 'true' : undefined}
      data-worktree-drag-id={
        ctx.groupKeyByRowKey.get(itemRow.rowKey) ? itemRow.worktree.id : undefined
      }
      {...project?.drag.headerAttributes}
      className={cn(
        'group/tree-row',
        project && 'group/project-row',
        project?.drag.isDragging && 'opacity-50',
        // Why: don't transition 'transform' — it lags/flashes when TanStack Virtual repositions adjacent rows.
        'relative transition-[opacity,filter] duration-150 ease-out',
        ctx.worktreeDragState.draggingWorktreeId === worktreeIdentity &&
          // Why: the fixed drag preview is the affordance; a translucent source row would bleed through sticky headers/footers.
          'pointer-events-none opacity-0'
      )}
      data-scroll-reveal-highlight={
        ctx.highlightedRevealRowKey === itemRow.rowKey ? 'true' : undefined
      }
      onClick={forwardOptionPressToCardSurface}
      onClickCapture={ctx.onRowClickCapture}
      onPointerDown={(event) => {
        // A merged row moves its project, as the header it replaces would.
        if (project?.drag.onPointerDown) {
          project.drag.onPointerDown(event)
        } else {
          ctx.onRowPointerDown(event, itemRow.worktree, itemRow.rowKey)
        }
      }}
      style={{
        marginLeft: surfaceInset < 0 ? surfaceInset : undefined,
        paddingLeft: surfaceInset > 0 ? surfaceInset : undefined,
        paddingRight: right || undefined
      }}
    >
      {project ? (
        <MergedProjectContext.Provider value={project.parts}>{card}</MergedProjectContext.Provider>
      ) : (
        card
      )}
    </div>
  )
}
