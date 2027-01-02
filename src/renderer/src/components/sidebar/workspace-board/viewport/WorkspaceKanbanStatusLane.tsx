import React, { useMemo, useRef } from 'react'
import { Plus } from 'lucide-react'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import WorkspaceKanbanLaneCardList from './WorkspaceKanbanLaneCardList'
import { WorkspaceKanbanColumnResizeHandle } from './WorkspaceKanbanColumnResizeHandle'
import { WorkspaceKanbanLaneHeader } from './WorkspaceKanbanLaneHeader'
import { serializeWorkspaceLaneFullIds } from '../drag/workspace-kanban-filtered-drop-index'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type WorkspaceKanbanStatusLaneProps = {
  status: WorkspaceStatusDefinition
  items: readonly Worktree[]
  /** Lane membership before search filtering; defaults to the rendered items. */
  totalCount?: number
  hasQuery?: boolean
  fullWorktreeIds?: readonly string[]
  repoMap: Map<string, Repo>
  activeWorktreeIdentity: string | null
  columnWidth: number
  isResizingColumn: boolean
  isDragTarget: boolean
  nativeDragEnabled?: boolean
  renderCards: boolean
  selectedWorktreeIds: ReadonlySet<string>
  selectedWorktrees: readonly Worktree[]
  onDragOver: (event: React.DragEvent, statusId: string) => void
  onDragLeave: (event: React.DragEvent) => void
  onDrop: (event: React.DragEvent, statusId: string) => void
  onActivate: () => void
  onSelectionGesture: (event: React.MouseEvent<HTMLElement>, worktreeId: string) => boolean
  onContextMenuSelect: (
    event: React.MouseEvent<HTMLElement>,
    worktree: Worktree
  ) => readonly Worktree[]
  onAssignWorkspaceStatus?: (worktreeKeys: readonly string[], status: WorkspaceStatus) => void
  onCreateWorktree: (statusId: string) => void
  onColumnResizeStart: (event: React.PointerEvent<HTMLElement>) => void
  onColumnResizeKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
}

function WorkspaceKanbanStatusLane({
  status,
  items,
  totalCount,
  hasQuery = false,
  fullWorktreeIds,
  repoMap,
  activeWorktreeIdentity,
  columnWidth,
  isResizingColumn,
  isDragTarget,
  nativeDragEnabled = true,
  renderCards,
  selectedWorktreeIds,
  selectedWorktrees,
  onDragOver,
  onDragLeave,
  onDrop,
  onActivate,
  onSelectionGesture,
  onContextMenuSelect,
  onAssignWorkspaceStatus,
  onCreateWorktree,
  onColumnResizeStart,
  onColumnResizeKeyDown
}: WorkspaceKanbanStatusLaneProps): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const laneScrollRef = useRef<HTMLDivElement | null>(null)
  const meta = getWorkspaceStatusVisualMeta(status, t)
  const statusLabel = translateWorkspaceBoardStatusLabel(status, t)
  // Only filtered-away cards justify No matches; intrinsically empty lanes remain Empty.
  const laneTotalCount = totalCount ?? items.length
  const isFiltered = hasQuery && laneTotalCount > 0
  // Memoize full-lane ID serialization to avoid rebuilding large strings on unrelated board renders.
  const laneFullIdsAttribute = useMemo(() => {
    if (!hasQuery) {
      return undefined
    }
    return (
      serializeWorkspaceLaneFullIds(fullWorktreeIds ?? items.map(getWorktreeHostIdentity)) ??
      undefined
    )
  }, [fullWorktreeIds, hasQuery, items])
  const createTooltip = t(
    'auto.components.sidebar.WorkspaceKanbanStatusLane.newWorkspaceIn',
    'New workspace in {{status}}',
    { status: statusLabel }
  )
  return (
    <section
      data-workspace-status-drop-target=""
      data-workspace-status={status.id}
      aria-label={statusLabel}
      // Filtered drag/drop needs full membership beyond rendered cards; omit the extra DOM payload when unfiltered.
      data-workspace-lane-full-ids={laneFullIdsAttribute}
      data-contextual-tour-target={
        status.id === 'completed' ? 'workspace-board-done-lane' : undefined
      }
      className={cn(
        'group/lane',
        'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-t-2 border-worktree-sidebar-border transition-colors',
        meta.border,
        meta.laneTint,
        isDragTarget && 'border-worktree-sidebar-ring bg-worktree-sidebar-accent/70',
        'data-[workspace-board-external-drag-target=true]:border-worktree-sidebar-ring data-[workspace-board-external-drag-target=true]:bg-worktree-sidebar-accent/70'
      )}
      onDragOver={(event) => onDragOver(event, status.id)}
      onDragLeave={onDragLeave}
      onDrop={(event) => onDrop(event, status.id)}
    >
      <WorkspaceKanbanColumnResizeHandle
        columnWidth={columnWidth}
        isResizing={isResizingColumn}
        onResizeStart={onColumnResizeStart}
        onResizeKeyDown={onColumnResizeKeyDown}
      />
      <WorkspaceKanbanLaneHeader
        status={status}
        label={statusLabel}
        count={isFiltered ? `${items.length} / ${laneTotalCount}` : items.length}
        createTooltip={createTooltip}
        onCreateWorktree={onCreateWorktree}
      />

      <div
        ref={laneScrollRef}
        data-workspace-board-lane-scroll=""
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 py-2 scrollbar-sleek"
      >
        {items.length > 0 ? (
          renderCards ? (
            <WorkspaceKanbanLaneCardList
              items={items}
              repoMap={repoMap}
              activeWorktreeIdentity={activeWorktreeIdentity}
              scrollRef={laneScrollRef}
              selectedWorktreeIds={selectedWorktreeIds}
              selectedWorktrees={selectedWorktrees}
              nativeDragEnabled={nativeDragEnabled}
              onActivate={onActivate}
              onSelectionGesture={onSelectionGesture}
              onContextMenuSelect={onContextMenuSelect}
              onAssignWorkspaceStatus={onAssignWorkspaceStatus}
            />
          ) : null
        ) : (
          <div className="flex h-20 items-center justify-center rounded-md border border-dashed border-border/70 text-[11px] text-muted-foreground">
            {isFiltered
              ? t('auto.components.sidebar.WorkspaceKanbanStatusLane.2df01a03ff', 'No matches')
              : t('auto.components.sidebar.WorkspaceKanbanStatusLane.8ad104642b', 'Empty')}
          </div>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className={cn(
                'mt-2 h-7 w-full can-hover:opacity-0 transition-opacity',
                'group-hover/lane:opacity-100 group-focus-within/lane:opacity-100'
              )}
              aria-label={createTooltip}
              onClick={() => onCreateWorktree(status.id)}
            >
              <Plus className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {createTooltip}
          </TooltipContent>
        </Tooltip>
      </div>
    </section>
  )
}

export default React.memo(WorkspaceKanbanStatusLane)
