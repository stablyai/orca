import {
  getRootProjectHeaderKey,
  getRootProjectHeaderOccurrenceKey
} from '../drag/root-project-header-drop'
import React from 'react'
import { ProjectHeaderHostLabel, ProjectHeaderHostTooltip } from './ProjectHeaderHostLabel'
import { cn } from '@/lib/class-names'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'

import '@/store/project-groups/project-group-owner-routing'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getHeaderDragRepo,
  isSingleHostProjectHeader
} from '../../../../../../shared/sidebar-list/row-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import '../../workspace-status/presentation/workspace-status'
import { getWorkspaceStatusFromGroupKey } from '../../../../../../shared/workspace/status/workspace-statuses'
import { translateWorkspaceStatusHeaderLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import { getShiftedStickyHeaderRowProps } from '../drag/worktree-closed-up-offsets'
import { canCollapseSectionHeader, getSidebarHeaderVisual } from './header-visuals'
import { resolveProjectGroupHeaderColor } from './project-header-color'
import { ProjectHeaderActions } from './ProjectHeaderActions'
import {
  getProjectGroupHeaderPaddingLeft,
  PINNED_SECTION_HEADER_PADDING_LEFT,
  WORKTREE_SECTION_HEADER_PADDING_LEFT
} from './indentation'
import {
  FolderPathStatusIndicator,
  isFolderWorkspaceCreateDisabled
} from './FolderPathStatusIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
import { FolderGroupWslBridgeOfflineIndicator } from './FolderGroupWslBridgeOfflineIndicator'
import {
  folderBackedProjectGroupOf,
  folderBackedProjectGroupPathStatus
} from './section-header-folder-group'
import {
  ProjectGroupCreateWorkspaceButton,
  ProjectGroupHeaderMenu
} from './project-group-header-actions'
import { RepoHeaderMenuScope, RepoHeaderRepoButtons } from './repo-header-project-actions'
import { shouldIgnoreRepoHeaderToggle, toggleSectionHeaderCollapse } from './header-event-guards'
import { SectionHeaderCollapseAffordance } from './SectionHeaderCollapseAffordance'
import { getWorktreeOptionId } from './option-dom'
import type { RenderWorktreeSectionHeaderRowArgs } from './section-header-row-context'
import type { Translate } from '@/i18n/use-translate'

export function renderWorktreeSectionHeaderRow(
  args: RenderWorktreeSectionHeaderRowArgs,
  t?: Translate
): React.JSX.Element {
  const { ctx, row, vItem, isActiveStickyHeader, previewOffset = 0 } = args
  const { headerDrag } = ctx
  const { isRepoHeader, isProjectGroupHeader, usesRootProjectDrag, headerRepo } = {
    isRepoHeader: ctx.groupBy === 'repo' && row.repo !== undefined,
    isProjectGroupHeader: ctx.groupBy === 'repo' && row.projectGroup !== undefined,
    usesRootProjectDrag: Boolean(
      headerDrag.rootProjectHeaderKeys && (row.projectGroupDepth ?? 0) === 0
    ),
    headerRepo:
      ctx.groupBy === 'repo' && row.repo !== undefined
        ? headerDrag.rootProjectHeaderKeys && (row.projectGroupDepth ?? 0) === 0
          ? (row.anchorRepo ?? row.repo)
          : getHeaderDragRepo(row)
        : undefined
  }
  const projectIdForHeader = headerRepo?.id
  const projectGroupIdForHeader =
    isProjectGroupHeader && !row.repo && typeof row.projectGroup?.id === 'string'
      ? row.projectGroup.id
      : undefined
  const projectGroupDragIdForHeader =
    row.repeated && !usesRootProjectDrag ? undefined : projectGroupIdForHeader
  const projectGroupHostIdForHeader =
    row.projectGroup && 'createdFrom' in row.projectGroup
      ? getRepoExecutionHostId(row.projectGroup)
      : undefined
  const repoHeaderIndex = headerRepo && headerDrag.repoHeaderIndexByRepoId.get(headerRepo.id)
  const repoHeaderBucketKey = headerRepo && headerDrag.repoHeaderBucketByRepoId.get(headerRepo.id)
  const projectGroupHeaderIndex =
    projectGroupDragIdForHeader !== undefined
      ? headerDrag.projectGroupHeaderIndexByGroupId.get(projectGroupDragIdForHeader)
      : undefined
  const projectGroupHeaderBucketKey =
    projectGroupDragIdForHeader !== undefined
      ? headerDrag.projectGroupHeaderBucketByGroupId.get(projectGroupDragIdForHeader)
      : undefined
  const rootProjectHeaderKey = usesRootProjectDrag ? getRootProjectHeaderKey(row) : undefined
  const rootProjectHeaderCount = rootProjectHeaderKey
    ? (headerDrag.rootProjectHeaderCountByOccurrenceKey.get(
        getRootProjectHeaderOccurrenceKey(rootProjectHeaderKey, row.hostId)
      ) ??
      headerDrag.rootProjectHeaderCountByOccurrenceKey.get(
        getRootProjectHeaderOccurrenceKey(rootProjectHeaderKey)
      ))
    : undefined
  const isDraggableRepoHeader = Boolean(
    headerDrag.canReorderRepoHeaders &&
    projectIdForHeader &&
    repoHeaderBucketKey &&
    (window.api?.ownership?.dropTarget ||
      (rootProjectHeaderCount !== undefined
        ? rootProjectHeaderCount > 1
        : (headerDrag.sidebarRepoHeaderIdsByBucket.get(repoHeaderBucketKey)?.length ?? 0) > 1))
  )
  const isDraggableProjectGroupHeader = Boolean(
    headerDrag.canReorderProjectGroupHeaders &&
    projectGroupDragIdForHeader &&
    projectGroupHeaderBucketKey &&
    (rootProjectHeaderCount !== undefined
      ? rootProjectHeaderCount > 1
      : (headerDrag.sidebarProjectGroupHeaderIdsByBucket.get(projectGroupHeaderBucketKey)?.length ??
          0) > 1)
  )
  const isDraggingThis =
    headerDrag.canReorderRepoHeaders &&
    headerDrag.repoDrag.state.draggingRepoId === projectIdForHeader
  const isDraggingThisProjectGroup =
    headerDrag.canReorderProjectGroupHeaders &&
    headerDrag.projectGroupDrag.state.draggingGroupId === projectGroupDragIdForHeader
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
  const repoHeaderColor = resolveProjectGroupHeaderColor({
    groupBy: ctx.groupBy,
    headerKey: row.key,
    badgeColor: row.repo?.badgeColor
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
        args.hasHeaderTopSpacing && !isActiveStickyHeader && 'pt-1',
        args.dragSettling &&
          !isActiveStickyHeader &&
          'transition-transform duration-150 ease-out will-change-transform',
        isActiveStickyHeader
          ? cn('sticky z-20 bg-worktree-sidebar', args.hasStickyHost ? 'top-[35px]' : '-top-px')
          : 'absolute top-0'
      )}
      {...getShiftedStickyHeaderRowProps(
        vItem,
        isActiveStickyHeader,
        args.stickyPush,
        previewOffset
      )}
    >
      <ProjectHeaderHostTooltip label={label} context={hostContext}>
        <RepoHeaderMenuScope
          repo={row.repo && ctx.groupBy === 'repo' ? row.repo : null}
          hostRepos={row.hostRepos}
          label={label}
          projectGroups={ctx.projectGroups}
          actions={ctx.projectActions}
        >
          <div
            id={getWorktreeOptionId(row.key)}
            // Why: a header with nothing to toggle is not a button; `group` keeps its host label nameable.
            role={canToggle ? 'button' : hostContext ? 'group' : undefined}
            tabIndex={canToggle ? 0 : undefined}
            aria-label={hostContext ? `${label} — ${hostContext.label}` : undefined}
            aria-expanded={showHeaderCollapseAffordance ? !isHeaderCollapsed : undefined}
            data-root-project-header-key={rootProjectHeaderKey}
            data-root-project-header-host={rootProjectHeaderKey ? (row.hostId ?? '') : undefined}
            data-root-project-header-section-end={
              rootProjectHeaderKey
                ? headerDrag.rootProjectHeaderSectionEndByKey.get(
                    getRootProjectHeaderOccurrenceKey(rootProjectHeaderKey, row.hostId)
                  )
                : undefined
            }
            data-repo-header-id={projectIdForHeader}
            data-repo-header-index={repoHeaderIndex}
            data-repo-header-bucket={repoHeaderBucketKey}
            data-repo-header-section-end={
              projectIdForHeader
                ? headerDrag.repoHeaderSectionEndByRepoId.get(projectIdForHeader)
                : undefined
            }
            // Padding remains a drag handle; only the title shows grab so action buttons never inherit it.
            data-repo-header-drag-handle={isDraggableRepoHeader ? '' : undefined}
            data-project-group-header-id={projectGroupDragIdForHeader}
            data-project-group-header-index={projectGroupHeaderIndex}
            data-project-group-header-bucket={projectGroupHeaderBucketKey}
            data-project-group-header-section-end={
              projectGroupDragIdForHeader
                ? headerDrag.projectGroupHeaderSectionEndByGroupId.get(projectGroupDragIdForHeader)
                : undefined
            }
            data-project-group-header-drag-handle={isDraggableProjectGroupHeader ? '' : undefined}
            data-workspace-status-drop-target={headerWorkspaceStatus ? '' : undefined}
            data-workspace-status={headerWorkspaceStatus ?? undefined}
            data-workspace-pin-drop-target={isPinnedHeader ? '' : undefined}
            className={cn(
              'group relative flex h-7 w-full items-center gap-1.5 pr-2 text-left transition-all',
              (isDraggableRepoHeader || isDraggableProjectGroupHeader) && 'select-none',
              canToggle &&
                !(isDraggableRepoHeader || isDraggableProjectGroupHeader) &&
                'cursor-pointer',
              ctx.highlightedRevealRowKey === row.key &&
                'rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/50',
              (isDraggingThis || isDraggingThisProjectGroup) &&
                'bg-accent/80 ring-1 ring-ring/40 shadow-md rounded-md scale-[1.01]',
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
            onPointerDown={
              isDraggableRepoHeader && headerRepo
                ? (event) => headerDrag.repoDrag.onHandlePointerDown(event, headerRepo)
                : isDraggableProjectGroupHeader && projectGroupDragIdForHeader
                  ? (event) =>
                      headerDrag.projectGroupDrag.onHandlePointerDown(
                        event,
                        projectGroupDragIdForHeader
                      )
                  : undefined
            }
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
              data-repo-header-drag-handle={isDraggableRepoHeader ? '' : undefined}
              data-project-group-header-drag-handle={isDraggableProjectGroupHeader ? '' : undefined}
              className={cn(
                'flex min-w-0 flex-1 items-center gap-1.5 self-stretch',
                hostContext && 'can-hover:pr-18',
                (isDraggableRepoHeader || isDraggableProjectGroupHeader) &&
                  'cursor-grab active:cursor-grabbing'
              )}
            >
              {isPinnedHeader ? null : (
                <div
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-[4px]',
                    repoHeaderColor ? 'text-muted-foreground' : headerVisual.tone
                  )}
                >
                  {row.repo && repoHeaderColor ? (
                    // Same resolved mark as the workspace cards, so auto colors and clash boxes match.
                    <RepoMark repo={row.repo} size="md" />
                  ) : row.repo ? (
                    <RepoIconGlyph
                      repoIcon={row.repo.repoIcon}
                      className="size-4"
                      iconClassName="size-3.5"
                    />
                  ) : (
                    <headerVisual.icon className="size-3" />
                  )}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <div className={cn('min-w-0 truncate text-[13px] leading-4', headerTitleTone)}>
                    {label}
                  </div>
                  {isPinnedHeader ? collapseAffordance : null}
                  {hostContext ? <ProjectHeaderHostLabel context={hostContext} /> : null}
                  <RepoForkIndicator upstream={row.repo?.upstream} />
                  <FolderPathStatusIndicator status={projectGroupPathStatus} />
                  <FolderGroupWslBridgeOfflineIndicator
                    group={folderBackedProjectGroup}
                    label={label}
                    hostId={projectGroupHostIdForHeader}
                    onDelete={ctx.onDeleteProjectGroup}
                  />
                  {isRepoHeader ? (
                    <RepoScanUnavailableIndicator repo={row.repo!} headerHostId={row.hostId} />
                  ) : null}
                </div>
              </div>
            </div>

            {isPinnedHeader ? null : (
              <ProjectHeaderActions>
                {collapseAffordance}

                {isProjectGroupHeader && !row.repo && projectGroupIdForHeader ? (
                  <ProjectGroupHeaderMenu
                    groupId={projectGroupIdForHeader}
                    hostId={projectGroupHostIdForHeader}
                    label={label}
                    projectGroup={folderBackedProjectGroup}
                    onRefreshProjectGroup={ctx.onRefreshProjectGroup}
                    onRename={ctx.onRenameProjectGroup}
                    onDelete={ctx.onDeleteProjectGroup}
                  />
                ) : null}

                {folderBackedProjectGroup ? (
                  <ProjectGroupCreateWorkspaceButton
                    projectGroup={folderBackedProjectGroup}
                    label={label}
                    pathStatus={projectGroupPathStatus}
                    disabled={isFolderWorkspaceCreateDisabled(projectGroupPathStatus)}
                    onCreate={ctx.onCreateFolderWorkspace}
                  />
                ) : null}

                {row.repo && ctx.groupBy === 'repo' ? (
                  <RepoHeaderRepoButtons
                    repo={row.repo}
                    hostRepos={row.hostRepos}
                    label={label}
                    pinHost={isSingleHostProjectHeader(row)}
                    hostLocalized={row.hostId !== undefined}
                    projectGroups={ctx.projectGroups}
                    actions={ctx.projectActions}
                  />
                ) : null}
              </ProjectHeaderActions>
            )}
          </div>
        </RepoHeaderMenuScope>
      </ProjectHeaderHostTooltip>
    </div>
  )
}
