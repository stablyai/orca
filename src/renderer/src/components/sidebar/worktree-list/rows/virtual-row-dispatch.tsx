import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/class-names'
import { isLiftedRowKey } from '@/lib/list-interaction/lifted-virtual-rows'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition
} from '../../../../../../shared/worktree/types'
import { getWorkspaceStatus } from '../../../../../../shared/workspace/status/workspace-statuses'
import { PINNED_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { isPinnedWorktreeRow, isWorkspaceItemRow } from '../listing/renderable-rows'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getStickyHeaderRowProps,
  getWorktreeVirtualRowTransform,
  HOST_STICKY_PINNED_HEIGHT,
  shouldUseHeaderTopSpacing,
  type ActiveStickyIndexes
} from '../viewport/virtual-rows'
import type { LineageRowProjection } from '../listing/lineage-row-projection'
import { getRenderRowKey, type RenderRow } from '../listing/render-row'
import type { ImportedWorktreeCardActionState } from '../listing/imported-worktrees-card-actions'
import type { NewExternalWorktreesInboxActionState } from '../listing/new-external-worktrees-inbox-actions'
import type { useHostHeaderDrag } from '../drag/host-header-drag'
import { HostSectionHeader } from './HostSectionHeader'
import { renderFolderWorkspaceOption, type FolderWorkspaceRowContext } from './folder-row'
import type { LineageToggleHandler } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import {
  renderImportedWorktreesVirtualRow,
  renderNewExternalWorktreesInboxVirtualRow,
  renderPendingCreationVirtualRow
} from './notice-rows'
import { renderWorktreeItemRow, type WorktreeItemRowContext } from './item-row'
import { LineageGuides, ProjectTreeGuide } from './lineage-guides'
import {
  getProjectGroupHeaderPaddingLeft,
  PROJECT_TREE_ICON_CENTER_OFFSET,
  WORKTREE_CARD_SURFACE_MARGIN
} from './indentation'
import { renderProjectWindowMarkerVirtualRow } from './ProjectWindowMarkerRow'
import { renderWorktreeSectionHeaderRow } from './SectionHeader'
import { getCollapsibleSectionHeaderKeys } from './header-event-guards'
import type { SectionHeaderRowContext } from './section-header-row-context'
import type { WorktreeRowDragState } from '../drag/row-state'
import type { Translate } from '@/i18n/use-translate'

export type WorktreeVirtualRowContext = {
  dragUnitsByRow: ReadonlyMap<number, { identity: string }>
  hiddenDragRanges: readonly { start: number; end: number }[]
  projection: LineageRowProjection
  newCardStyleV2: boolean
  activeFamilyRoots: ReadonlySet<number>
  renderRows: RenderRow[]
  firstHeaderIndex: number
  activeStickyRef: React.MutableRefObject<ActiveStickyIndexes>
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
  groupBy: WorktreeGroupBy
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  activeWorktreeId: string | null
  worktreeDragState: WorktreeRowDragState
  orderedHostIds: readonly string[]
  hostDrag: ReturnType<typeof useHostHeaderDrag>
  toggleGroupWithScrollAnchor: (groupKey: string) => void
  header: SectionHeaderRowContext
  item: WorktreeItemRowContext
  folderWorkspace: FolderWorkspaceRowContext
  importedWorktreeCardActionState: ReadonlyMap<string, ImportedWorktreeCardActionState>
  newExternalWorktreeInboxActionState: ReadonlyMap<string, NewExternalWorktreesInboxActionState>
  onShowImportedWorktrees: (repo: Repo) => void
  onKeepImportedWorktreesHidden: (repo: Repo) => void
  onOpenWorktreeVisibility: (
    repo: Parameters<SectionHeaderRowContext['projectActions']['onOpenWorktreeVisibility']>[0]
  ) => void
  onOpenSuppressExternalWorktreeInbox: (repo: Repo) => void
  onWorkspaceStatusDragOver: (event: React.DragEvent, status: WorkspaceStatus) => void
  onWorkspaceStatusDragLeave: (event: React.DragEvent) => void
  onWorkspaceStatusDrop: (event: React.DragEvent, status: WorkspaceStatus) => void
}

const headingReposByRows = new WeakMap<readonly RenderRow[], (Repo | undefined)[]>()

/** For each row, the project copy its heading stands for. */
function headingRepos(rows: readonly RenderRow[]): (Repo | undefined)[] {
  let repos = headingReposByRows.get(rows)
  if (!repos) {
    let heading: Repo | undefined
    repos = rows.map((row) => {
      if (row.type === 'header') {
        heading = row.repo
      }
      return heading
    })
    headingReposByRows.set(rows, repos)
  }
  return repos
}

function renderHostHeaderVirtualRow(
  ctx: WorktreeVirtualRowContext,
  row: Extract<RenderRow, { type: 'host-header' }>,
  vItem: VirtualItem
): React.JSX.Element {
  // Incoming hosts must cover the outgoing sticky group before they pin.
  const isActiveStickyHost = ctx.activeStickyRef.current.hostIndex === vItem.index
  const hasHeaderTopSpacing = shouldUseHeaderTopSpacing({
    rows: ctx.renderRows,
    index: vItem.index,
    firstHeaderIndex: ctx.firstHeaderIndex
  })
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-sticky-header=""
      data-worktree-sticky-header-active={isActiveStickyHost ? '' : undefined}
      data-index={vItem.index}
      ref={ctx.measureVirtualRowElement}
      className={cn(
        'left-0 right-0 z-30 bg-worktree-sidebar',
        hasHeaderTopSpacing && !isActiveStickyHost && 'pt-1',
        isActiveStickyHost ? 'sticky -top-px' : 'absolute top-0'
      )}
      {...getStickyHeaderRowProps(
        vItem,
        isActiveStickyHost,
        ctx.activeStickyRef.current.hostPush,
        ctx.activeStickyRef.current.groupIndex === null ? HOST_STICKY_PINNED_HEIGHT : null
      )}
    >
      <HostSectionHeader
        row={row}
        onToggle={() => ctx.toggleGroupWithScrollAnchor(row.key)}
        onDragPointerDown={
          ctx.orderedHostIds.length > 1
            ? (e) => ctx.hostDrag.onHandlePointerDown(e, row.hostId)
            : undefined
        }
        dragging={ctx.hostDrag.state.draggingHostId === row.hostId}
      />
    </div>
  )
}

function folderLineageToggle(
  ctx: WorktreeVirtualRowContext,
  row: { lineageGroupKey?: string }
): LineageToggleHandler | undefined {
  return row.lineageGroupKey ? ctx.item.getLineageToggleHandler(row.lineageGroupKey) : undefined
}

function isProjectTreeWorkspaceRow(row: RenderRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.type === 'item' || row.type === 'folder-workspace') &&
    !isPinnedWorktreeRow(row)
  )
}

function isProjectNoticeRow(row: RenderRow): boolean {
  return (
    row.type === 'imported-worktrees-card' ||
    row.type === 'new-external-worktrees-inbox' ||
    row.type === 'pending-creation'
  )
}

function headerHasExpandedProjectChildren(
  ctx: WorktreeVirtualRowContext,
  row: Extract<RenderRow, { type: 'header' }>,
  index: number
): boolean {
  if (
    ctx.groupBy !== 'repo' ||
    row.key === PINNED_GROUP_KEY ||
    ctx.header.collapsedGroups.has(row.collapseKey ?? row.key)
  ) {
    return false
  }
  for (let nextIndex = index + 1; nextIndex < ctx.renderRows.length; nextIndex += 1) {
    const nextRow = ctx.renderRows[nextIndex]
    if (isProjectNoticeRow(nextRow)) {
      continue
    }
    return isProjectTreeWorkspaceRow(nextRow)
  }
  return false
}

function getProjectTreeRowGuide(
  ctx: WorktreeVirtualRowContext,
  row: Extract<RenderRow, { type: 'item' | 'folder-workspace' }>,
  frameRoot: number
): { x: number; hasNextInProject: boolean } | null {
  if (ctx.groupBy !== 'repo' || isPinnedWorktreeRow(row)) {
    return null
  }
  const rootFrame = ctx.projection.frames[frameRoot]
  const hasNextInProject = isProjectTreeWorkspaceRow(ctx.renderRows[rootFrame.end + 1])
  const rootRow = ctx.renderRows[frameRoot]
  const ownerRow = rootRow?.type === 'item' || rootRow?.type === 'folder-workspace' ? rootRow : row
  // Folder-backed project groups emit children one depth deeper than their owning header.
  const groupDepth =
    ownerRow.type === 'folder-workspace'
      ? Math.max(0, ownerRow.groupDepth - 1)
      : ownerRow.groupDepth
  return {
    x: getProjectGroupHeaderPaddingLeft(groupDepth) + PROJECT_TREE_ICON_CENTER_OFFSET,
    hasNextInProject
  }
}

// Header frames retain sticky positioning; each workspace owns its measured slot.
export function renderWorktreeVirtualRow(
  ctx: WorktreeVirtualRowContext,
  row: RenderRow,
  vItem: VirtualItem,
  t?: Translate
): React.JSX.Element | null {
  if (row.type === 'host-header') {
    return renderHostHeaderVirtualRow(ctx, row, vItem)
  }

  if (row.type === 'header') {
    return renderWorktreeSectionHeaderRow(
      {
        ctx: ctx.header,
        row,
        vItem,
        isActiveStickyHeader: ctx.activeStickyRef.current.groupIndex === vItem.index,
        hasStickyHost: ctx.activeStickyRef.current.hostIndex !== null,
        stickyPush: ctx.activeStickyRef.current.groupPush,
        hasHeaderTopSpacing: shouldUseHeaderTopSpacing({
          rows: ctx.renderRows,
          index: vItem.index,
          firstHeaderIndex: ctx.firstHeaderIndex
        }),
        hasExpandedChildren: headerHasExpandedProjectChildren(ctx, row, vItem.index),
        collapsibleHeaderKeys: getCollapsibleSectionHeaderKeys(ctx.renderRows),
        measureVirtualRowElement: ctx.measureVirtualRowElement
      },
      t
    )
  }

  if (row.type === 'imported-worktrees-card') {
    return renderImportedWorktreesVirtualRow({
      row,
      vItem,
      measureVirtualRowElement: ctx.measureVirtualRowElement,
      actionStateByProjectId: ctx.importedWorktreeCardActionState,
      onShow: ctx.onShowImportedWorktrees,
      onKeepHidden: ctx.onKeepImportedWorktreesHidden
    })
  }

  if (row.type === 'new-external-worktrees-inbox') {
    return renderNewExternalWorktreesInboxVirtualRow({
      row,
      vItem,
      measureVirtualRowElement: ctx.measureVirtualRowElement,
      actionState: ctx.newExternalWorktreeInboxActionState.get(getRepoHostIdentity(row.repo)),
      onReview: ctx.onOpenWorktreeVisibility,
      onSuppress: ctx.onOpenSuppressExternalWorktreeInbox
    })
  }

  if (row.type === 'pending-creation') {
    return renderPendingCreationVirtualRow({
      row,
      vItem,
      measureVirtualRowElement: ctx.measureVirtualRowElement
    })
  }

  if (row.type === 'project-window-marker') {
    return renderProjectWindowMarkerVirtualRow({
      row,
      vItem,
      measureVirtualRowElement: ctx.measureVirtualRowElement
    })
  }

  const frame = ctx.projection.frames[vItem.index]
  const folder = row.type === 'folder-workspace'
  const itemWorkspaceStatus =
    !folder && ctx.groupBy === 'workspace-status'
      ? getWorkspaceStatus(row.worktree, ctx.workspaceStatuses)
      : null
  const itemKey = folder ? null : getWorktreeHostIdentity(row.worktree)
  const sourceHidden = ctx.hiddenDragRanges.some(
    ({ start, end }) => vItem.index >= start && vItem.index <= end
  )
  const itemPreviewOffset =
    (itemKey
      ? ctx.worktreeDragState.previewOffsetsByWorktreeId.get(
          ctx.dragUnitsByRow.get(vItem.index)?.identity ?? itemKey
        )
      : 0) ?? 0
  const activeFamily = ctx.activeFamilyRoots.has(frame.root)
  const familyHidden = ctx.hiddenDragRanges.some(
    ({ start, end }) => frame.root >= start && frame.root <= end
  )
  const projectTreeGuide = getProjectTreeRowGuide(ctx, row, frame.root)

  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-virtual-row-start={vItem.start}
      data-index={vItem.index}
      ref={ctx.measureVirtualRowElement}
      data-workspace-status-drop-target={itemWorkspaceStatus ? '' : undefined}
      data-workspace-status={itemWorkspaceStatus ?? undefined}
      className={cn(
        'absolute left-0 right-0 top-0',
        activeFamily && frame.root === vItem.index && 'worktree-sidebar-family-root',
        ctx.worktreeDragState.draggingWorktreeId !== null &&
          'transition-transform duration-150 ease-out will-change-transform'
      )}
      style={{
        transform: getWorktreeVirtualRowTransform(vItem.start, itemPreviewOffset)
      }}
      onDragOver={
        itemWorkspaceStatus
          ? (event) => ctx.onWorkspaceStatusDragOver(event, itemWorkspaceStatus)
          : undefined
      }
      onDragLeave={itemWorkspaceStatus ? ctx.onWorkspaceStatusDragLeave : undefined}
      onDrop={
        itemWorkspaceStatus
          ? (event) => ctx.onWorkspaceStatusDrop(event, itemWorkspaceStatus)
          : undefined
      }
    >
      <div
        className="relative"
        data-worktree-lineage-row={frame.guides || projectTreeGuide ? '' : undefined}
        style={{ paddingTop: frame.before, paddingBottom: frame.closing + frame.after }}
      >
        {projectTreeGuide && (frame.parent === null || projectTreeGuide.hasNextInProject) && (
          <ProjectTreeGuide
            x={projectTreeGuide.x}
            to={frame.left + WORKTREE_CARD_SURFACE_MARGIN}
            last={!projectTreeGuide.hasNextInProject}
            drawBranch={frame.parent === null}
            before={frame.before}
            height={vItem.size}
            hidden={sourceHidden || familyHidden}
          />
        )}
        {frame.guides && (
          <LineageGuides
            guides={frame.guides}
            before={frame.before}
            height={vItem.size}
            hidden={sourceHidden || familyHidden}
          />
        )}
        <div className={cn('relative', sourceHidden && 'pointer-events-none opacity-0')}>
          {folder
            ? renderFolderWorkspaceOption({
                ctx: ctx.folderWorkspace,
                row,
                frame,
                lineage: { onToggle: folderLineageToggle(ctx, row), childIsActive: activeFamily }
              })
            : renderWorktreeItemRow(
                ctx.item,
                row,
                frame,
                activeFamily && frame.root === vItem.index,
                headingRepos(ctx.renderRows)[vItem.index]
              )}
        </div>
      </div>
    </div>
  )
}

/** Paint one continuous backdrop per visible active family so virtual row boundaries never show seams. */
function renderActiveFamilyBackdrops(
  ctx: WorktreeVirtualRowContext,
  virtualItems: readonly VirtualItem[]
): React.JSX.Element[] | null {
  if (ctx.activeFamilyRoots.size === 0 || virtualItems.length === 0) {
    return null
  }
  const backdrops: React.JSX.Element[] = []
  for (const root of ctx.activeFamilyRoots) {
    const rootFrame = ctx.projection.frames[root]
    const rootRow = ctx.renderRows[root]
    if (!rootFrame || !rootRow) {
      continue
    }
    let first: VirtualItem | null = null
    let last: VirtualItem | null = null
    for (const vItem of virtualItems) {
      if (vItem.index < root) {
        continue
      }
      if (vItem.index > rootFrame.end) {
        break
      }
      if (!first && !isLiftedRowKey(vItem.key)) {
        first = vItem
      }
      last = vItem
    }
    if (!first || !last) {
      continue
    }
    const isClosed = rootFrame.end === root
    const includesTop = first.index === root
    const includesBottom = last.index === rootFrame.end
    const lastFrame = ctx.projection.frames[last.index]
    const top = first.start
    const height = Math.max(0, last.end - top - (includesBottom ? lastFrame.after : 0))
    const familyHidden = ctx.hiddenDragRanges.some(({ start, end }) => root >= start && root <= end)
    const rootKey = rootRow.type === 'item' ? getWorktreeHostIdentity(rootRow.worktree) : null
    const rootPreviewOffset =
      (rootKey
        ? ctx.worktreeDragState.previewOffsetsByWorktreeId.get(
            ctx.dragUnitsByRow.get(root)?.identity ?? rootKey
          )
        : 0) ?? 0
    const familyVariant =
      isWorkspaceItemRow(rootRow) &&
      isActiveSidebarWorkspace(
        rootRow.type === 'item'
          ? rootRow.worktree
          : folderWorkspaceToWorktree(rootRow.folderWorkspace),
        {
          worktreeId: ctx.item.activeWorktreeId,
          hostId: ctx.item.activeWorkspaceExecutionHostId
        }
      )
        ? ctx.item.getActiveSurfaceVariant(rootRow)
        : 'primary'
    backdrops.push(
      <div
        key={`family-backdrop:${getRenderRowKey(rootRow)}`}
        aria-hidden="true"
        data-worktree-family-segment={familyVariant}
        data-worktree-card-v2={ctx.newCardStyleV2 ? '' : undefined}
        data-worktree-family-closed={isClosed ? '' : undefined}
        className={cn(
          'pointer-events-none absolute top-0 border-x',
          familyHidden && 'opacity-0',
          includesTop && 'rounded-t-lg border-t',
          includesBottom && 'rounded-b-lg border-b',
          ctx.worktreeDragState.draggingWorktreeId !== null &&
            'transition-transform duration-150 ease-out will-change-transform'
        )}
        style={{
          left: rootFrame.left + 4,
          right: rootFrame.right,
          height,
          transform: getWorktreeVirtualRowTransform(top, rootPreviewOffset)
        }}
      />
    )
  }
  return backdrops.length > 0 ? backdrops : null
}

export function renderWorktreeVirtualRows(
  ctx: WorktreeVirtualRowContext,
  virtualItems: readonly VirtualItem[],
  t?: Translate
): React.JSX.Element {
  return (
    <>
      {renderActiveFamilyBackdrops(ctx, virtualItems)}
      {virtualItems.map((vItem) => {
        const row = ctx.renderRows[vItem.index]
        return row && !isLiftedRowKey(vItem.key)
          ? renderWorktreeVirtualRow(ctx, row, vItem, t)
          : null
      })}
    </>
  )
}
