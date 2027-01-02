import React from 'react'
import { ProjectHeaderHostLabel, ProjectHeaderHostTooltip } from './ProjectHeaderHostLabel'
import type { VirtualItem } from '@tanstack/react-virtual'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import { getRepoForkParent } from '../../../../../../shared/project/host-setup/repo-fork-parent'

import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getWorkspaceStatusFromGroupKey } from '../../../../../../shared/workspace/status/workspace-statuses'
import { translateWorkspaceStatusHeaderLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import {
  getStickyHeaderRowProps,
  GROUP_HEADER_ROW_HEIGHT,
  HOST_STICKY_PINNED_HEIGHT,
  SECONDARY_GROUP_HEADER_TOP_MARGIN,
  type StickyPushRange
} from '../viewport/virtual-rows'
import { canCollapseSectionHeader, getSidebarHeaderVisual } from './header-visuals'
import { resolveProjectGroupHeaderColor } from './project-header-color'
import { SectionHeaderActions } from './SectionHeaderActions'
import { ProjectGroupHeaderMenuScope } from './project-group-header-actions'
import { sectionHeaderDragModel } from './section-header-drag-model'
import { SectionHeaderIcon } from './SectionHeaderIcon'
import {
  getProjectGroupHeaderPaddingLeft,
  PINNED_SECTION_HEADER_PADDING_LEFT,
  WORKTREE_SECTION_HEADER_PADDING_LEFT
} from './indentation'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
import { FolderGroupWslBridgeOfflineIndicator } from './FolderGroupWslBridgeOfflineIndicator'
import {
  folderBackedProjectGroupOf,
  folderBackedProjectGroupPathStatus
} from './section-header-folder-group'
import { RepoHeaderMenuScope } from './repo-header-project-actions'
import { shouldIgnoreRepoHeaderToggle, toggleSectionHeaderCollapse } from './header-event-guards'
import { SectionHeaderCollapseAffordance } from './SectionHeaderCollapseAffordance'
import { getWorktreeOptionId } from './option-dom'
import type { SectionHeaderRowContext } from './section-header-row-context'
import type { Translate } from '@/i18n/use-translate'

function SectionHeaderMenuScope({
  ctx,
  row,
  label,
  projectGroupId,
  projectGroupHostId,
  folderBackedProjectGroup,
  children
}: {
  ctx: SectionHeaderRowContext
  row: GroupHeaderRow
  label: string
  projectGroupId: string | undefined
  projectGroupHostId: ExecutionHostId | undefined
  folderBackedProjectGroup: ProjectGroup | null
  children: React.ReactNode
}): React.JSX.Element {
  if (projectGroupId !== undefined) {
    return (
      <ProjectGroupHeaderMenuScope
        groupId={projectGroupId}
        hostId={projectGroupHostId}
        label={label}
        projectGroup={folderBackedProjectGroup}
        onRefreshProjectGroup={ctx.onRefreshProjectGroup}
        onCollapseProjectGroup={ctx.onCollapseProjectGroup}
        onRename={ctx.onRenameProjectGroup}
        onDelete={ctx.onDeleteProjectGroup}
      >
        {children}
      </ProjectGroupHeaderMenuScope>
    )
  }
  return (
    <RepoHeaderMenuScope
      repo={row.repo && ctx.groupBy === 'repo' ? row.repo : null}
      iconRepo={row.iconRepo}
      hostRepos={row.hostRepos}
      label={label}
      projectGroups={ctx.projectGroups}
      actions={ctx.projectActions}
    >
      {children}
    </RepoHeaderMenuScope>
  )
}

export function renderWorktreeSectionHeaderRow(
  args: {
    ctx: SectionHeaderRowContext
    row: GroupHeaderRow
    vItem: VirtualItem
    isActiveStickyHeader: boolean
    hasStickyHost: boolean
    stickyPush: StickyPushRange | null
    hasHeaderTopSpacing: boolean
    collapsibleHeaderKeys: ReadonlySet<string>
    measureVirtualRowElement: (element: HTMLDivElement | null) => void
  },
  t?: Translate
): React.JSX.Element {
  const { ctx, row, vItem, isActiveStickyHeader } = args
  const isRepoHeader = ctx.groupBy === 'repo' && row.repo !== undefined
  const isProjectGroupHeader = ctx.groupBy === 'repo' && row.projectGroup !== undefined
  const projectGroupId =
    isProjectGroupHeader && !row.repo && typeof row.projectGroup?.id === 'string'
      ? row.projectGroup.id
      : undefined
  const drag = sectionHeaderDragModel({
    row,
    headerDrag: ctx.headerDrag,
    isRepoHeader,
    projectGroupId,
    windowsAcceptDrops: Boolean(window.api?.ownership?.dropTarget)
  })
  // Why: rename/delete must route to the host that owns this row, not to whichever host has focus.
  const projectGroupHostId =
    row.projectGroup && 'createdFrom' in row.projectGroup
      ? getRepoExecutionHostId(row.projectGroup)
      : undefined
  const headerWorkspaceStatus =
    ctx.groupBy === 'workspace-status'
      ? getWorkspaceStatusFromGroupKey(row.key, ctx.workspaceStatuses)
      : null
  const isPinnedHeader = row.key === PINNED_GROUP_KEY
  // Why: Pinned drops its glyph, so it gets its own inset and a muted, lighter title.
  const sectionPaddingLeft = isPinnedHeader
    ? PINNED_SECTION_HEADER_PADDING_LEFT
    : WORKTREE_SECTION_HEADER_PADDING_LEFT
  const headerTitleTone = isPinnedHeader ? 'font-medium text-muted-foreground' : 'font-semibold'
  const headerVisual = getSidebarHeaderVisual(row.icon, ctx.workspaceStatuses, t)
  const label = translateWorkspaceStatusHeaderLabel(
    headerWorkspaceStatus,
    row.label ?? headerVisual.label ?? ''
  )
  const hostContext =
    ctx.groupBy === 'repo' ? ctx.projectHeaderHostContexts?.get(row.key) : undefined
  // The glyph and its tint come from the same checkout.
  const iconRepo = row.iconRepo ?? row.repo
  const repoHeaderColor = resolveProjectGroupHeaderColor({
    groupBy: ctx.groupBy,
    headerKey: row.key,
    badgeColor: iconRepo?.badgeColor
  })
  const folderBackedProjectGroup = folderBackedProjectGroupOf(row, isProjectGroupHeader)
  const projectGroupPathStatus = folderBackedProjectGroupPathStatus(ctx, folderBackedProjectGroup)
  const collapseKey = row.collapseKey ?? row.key
  const isHeaderCollapsed = ctx.collapsedGroups.has(collapseKey)
  const canToggle = args.collapsibleHeaderKeys.has(collapseKey) || isHeaderCollapsed
  const toggleHeader = (event: React.MouseEvent | React.KeyboardEvent): void =>
    toggleSectionHeaderCollapse(event, { collapseKey, canToggle }, ctx)
  // Why: repo/project/status/pinned/other-windows share compact section chrome; flat "All" stays a simple label.
  const showHeaderCollapseAffordance = canCollapseSectionHeader(row, headerWorkspaceStatus !== null)
  const collapseAffordance = showHeaderCollapseAffordance ? (
    <SectionHeaderCollapseAffordance
      collapsed={isHeaderCollapsed}
      highlightOnRowHover={isPinnedHeader}
      besideTitle={ctx.foldBesideTitle && !isPinnedHeader}
      onToggle={toggleHeader}
    />
  ) : null
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-sticky-header=""
      data-worktree-sticky-header-active={isActiveStickyHeader ? '' : undefined}
      data-index={vItem.index}
      ref={args.measureVirtualRowElement}
      className={cn(
        'left-0 right-0',
        // Why: drop the inter-group spacer once the header pins so it sits flush at top (see getActiveStickyHeaderIndexForScroll).
        args.hasHeaderTopSpacing && !isActiveStickyHeader && 'pt-1',
        isActiveStickyHeader
          ? cn(
              'sticky z-20 bg-worktree-sidebar',
              // Why: when a host card is pinned, the group tier pins flush beneath it, not at the viewport top.
              args.hasStickyHost ? 'top-[35px]' : '-top-px'
            )
          : 'absolute top-0'
      )}
      {...getStickyHeaderRowProps(
        vItem,
        isActiveStickyHeader,
        args.stickyPush,
        (args.hasStickyHost ? HOST_STICKY_PINNED_HEIGHT : 0) + GROUP_HEADER_ROW_HEIGHT,
        // The pinned host is the only content above; the dropped top spacing still counts.
        args.hasStickyHost
          ? vItem.start -
              HOST_STICKY_PINNED_HEIGHT +
              (args.hasHeaderTopSpacing ? SECONDARY_GROUP_HEADER_TOP_MARGIN : 0)
          : 0
      )}
    >
      <ProjectHeaderHostTooltip label={label} context={hostContext}>
        <SectionHeaderMenuScope
          ctx={ctx}
          row={row}
          label={label}
          projectGroupId={projectGroupId}
          projectGroupHostId={projectGroupHostId}
          folderBackedProjectGroup={folderBackedProjectGroup}
        >
          <div
            id={getWorktreeOptionId(row.key)}
            // Why: a header with nothing to toggle is not a button; `group` keeps its host label nameable.
            role={canToggle ? 'button' : hostContext ? 'group' : undefined}
            tabIndex={canToggle ? 0 : undefined}
            aria-label={hostContext ? `${label} — ${hostContext.label}` : undefined}
            aria-expanded={showHeaderCollapseAffordance ? !isHeaderCollapsed : undefined}
            {...drag.headerAttributes}
            data-workspace-status-drop-target={headerWorkspaceStatus ? '' : undefined}
            data-workspace-status={headerWorkspaceStatus ?? undefined}
            data-workspace-pin-drop-target={isPinnedHeader ? '' : undefined}
            className={cn(
              'group relative flex h-7 w-full items-center gap-1.5 pr-2 text-left transition-all',
              drag.isDraggable && 'select-none',
              canToggle && !drag.isDraggable && 'cursor-pointer',
              ctx.highlightedRevealRowKey === row.key &&
                'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/50',
              drag.isDragging && 'opacity-50',
              headerWorkspaceStatus &&
                ctx.dragOverStatus === headerWorkspaceStatus &&
                'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
              isPinnedHeader &&
                ctx.pinDragOver &&
                'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40',
              row.repo && 'overflow-hidden'
            )}
            style={{
              // Why: non-project headers like "All" are flat-list labels; don't reserve project hierarchy indent.
              paddingLeft:
                isRepoHeader || isProjectGroupHeader
                  ? getProjectGroupHeaderPaddingLeft(row.projectGroupDepth ?? 0)
                  : sectionPaddingLeft
            }}
            onDragOver={
              isPinnedHeader
                ? ctx.onWorkspacePinDragOver
                : headerWorkspaceStatus
                  ? (event) => ctx.onWorkspaceStatusDragOver(event, headerWorkspaceStatus)
                  : undefined
            }
            onDragLeave={
              isPinnedHeader
                ? ctx.onWorkspacePinDragLeave
                : headerWorkspaceStatus
                  ? ctx.onWorkspaceStatusDragLeave
                  : undefined
            }
            onDrop={
              headerWorkspaceStatus
                ? (event) => ctx.onWorkspaceStatusDrop(event, headerWorkspaceStatus)
                : undefined
            }
            {...(canToggle && drag.isDraggable ? keepPaneFocusPressProps : null)}
            onPointerDown={drag.onPointerDown}
            onClick={(event) => {
              if (!shouldIgnoreRepoHeaderToggle(event)) {
                toggleHeader(event)
              }
            }}
            onKeyDown={
              canToggle
                ? (e) => {
                    if (!shouldIgnoreRepoHeaderToggle(e) && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      toggleHeader(e)
                    }
                  }
                : undefined
            }
          >
            {/* Stretch the title’s grab area to row height; action attributes exclude buttons while padding still arms drag. */}
            <div
              {...drag.handleAttributes}
              className={cn(
                'flex min-w-0 flex-1 items-center gap-1.5 self-stretch',
                // Reserve the actions' width only while they overlay the fold arrow.
                ctx.foldBesideTitle &&
                  (hostContext || isRepoHeader || isProjectGroupHeader) &&
                  'can-hover:group-hover:pr-12 can-hover:group-has-[:focus-visible]:pr-12 can-hover:group-has-[button[aria-expanded=true]]:pr-12',
                drag.isDraggable && 'cursor-grab active:cursor-grabbing'
              )}
            >
              {isPinnedHeader ? null : (
                <SectionHeaderIcon
                  repo={iconRepo}
                  showsRepoColor={Boolean(repoHeaderColor)}
                  visual={headerVisual}
                />
              )}

              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <div className={cn('min-w-0 truncate text-[13px] leading-4', headerTitleTone)}>
                    {label}
                  </div>
                  {isPinnedHeader || ctx.foldBesideTitle ? collapseAffordance : null}
                  {hostContext ? <ProjectHeaderHostLabel context={hostContext} /> : null}
                  <RepoForkIndicator upstream={getRepoForkParent(row.repo)} />
                  <FolderPathStatusIndicator status={projectGroupPathStatus} />
                  <FolderGroupWslBridgeOfflineIndicator
                    group={folderBackedProjectGroup}
                    label={label}
                    hostId={projectGroupHostId}
                    onDelete={ctx.onDeleteProjectGroup}
                  />
                  {isRepoHeader ? (
                    <RepoScanUnavailableIndicator repo={row.repo!} headerHostId={row.hostId} />
                  ) : null}
                </div>
              </div>
            </div>

            {isPinnedHeader ? null : (
              <SectionHeaderActions
                ctx={ctx}
                row={row}
                label={label}
                projectGroupId={projectGroupId}
                projectGroupHostId={projectGroupHostId}
                folderBackedProjectGroup={folderBackedProjectGroup}
                folderPathStatus={projectGroupPathStatus}
              >
                {ctx.foldBesideTitle ? null : collapseAffordance}
              </SectionHeaderActions>
            )}
          </div>
        </SectionHeaderMenuScope>
      </ProjectHeaderHostTooltip>
    </div>
  )
}
