import React from 'react'
import { SidebarSectionContextMenu } from './SidebarSectionMenus'
import type { SidebarSection } from '#shared/sidebar-section-order'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { useCombinedRefs } from '@dnd-kit/utilities'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { animateSidebarSectionFold, SidebarSectionFoldChevron } from './sidebar-section-fold'

type SidebarSectionFold = {
  collapsed: boolean
  /** Spoken action, e.g. "Collapse Projects". */
  label: string
  /** Hover text when the spoken label carries more than the action; defaults to `label`. */
  tooltip?: string
  onToggle: () => void
  /** Nothing to fold yet: the button stays inert and the arrow is hidden. */
  disabled?: boolean
}

type SidebarSectionHeaderProps = {
  title: string
  /** Names the section for tests and tours, e.g. `projects`. */
  sectionId: string
  customizeSection?: SidebarSection
  /** The section's controls on the right; null leaves the row to the title and its summary. */
  actions: React.ReactNode
  /** Makes the title area a fold button; Bots and Projects share it. */
  fold?: SidebarSectionFold
  /** Shown after the title, e.g. a count or folded preview. */
  summary?: React.ReactNode
  /** A control right after the title; positioned so it stays clickable over the fold button. */
  titleAccessory?: React.ReactNode
  tourTarget?: string
  reorderable?: boolean
  /** Omit top margin when sitting directly under a popped-out window toolbar. */
  flushTop?: boolean
}

/** A top-level sidebar section's header row: its title on the left, its controls on the right. */
export function SidebarSectionHeader({
  title,
  sectionId,
  customizeSection,
  actions,
  fold,
  summary,
  titleAccessory,
  tourTarget,
  reorderable = false,
  flushTop = false
}: SidebarSectionHeaderProps): React.JSX.Element {
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({
    id: sectionId,
    disabled: !reorderable
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: sectionId,
    disabled: !reorderable
  })
  const headerRef = useCombinedRefs(setNodeRef, setDropRef)
  const showChevron = fold !== undefined && !fold.disabled
  const projectHeader = sectionId === 'projects' || sectionId === 'workspaces'
  const controlsPinned = useAppStoreKey(
    'settings',
    (settings) => settings?.alwaysShowSidebarHeaderControls === true
  )
  const header = (
    <div
      ref={headerRef}
      data-sidebar-section-header={fold || sectionId === 'bots' ? sectionId : undefined}
      data-sidebar-title-overlay={projectHeader && !fold?.collapsed ? '' : undefined}
      data-sidebar-controls-pinned={controlsPinned ? '' : undefined}
      className={cn(
        'group/sidebar-header flex h-8 min-w-0 shrink-0 items-center justify-between px-2',
        projectHeader ? 'gap-0.5 overflow-x-clip' : 'gap-1.5',
        !flushTop && 'mt-2',
        // A folded Projects header has no list below; match the pb-2 the other sections end with.
        projectHeader && fold?.collapsed && 'mb-2',
        isDragging && 'pointer-events-none opacity-0',
        isOver &&
          !isDragging &&
          'rounded-md outline-1 outline-offset-1 outline-worktree-sidebar-ring'
      )}
    >
      <div
        className={cn(
          'flex min-w-0 items-center',
          !projectHeader && 'gap-1',
          // The fold button spans the free header width; group/section-header lets summaries react to it.
          fold && 'group/section-header relative h-full flex-1'
        )}
        ref={!fold && reorderable ? setActivatorNodeRef : undefined}
        {...(!fold && reorderable ? listeners : {})}
        data-sidebar-section={fold || reorderable ? sectionId : undefined}
        data-contextual-tour-target={tourTarget}
      >
        {fold ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                ref={setActivatorNodeRef}
                {...listeners}
                {...keepPaneFocusPressProps}
                onMouseDown={(event) => {
                  // dnd-kit skips a press that is already prevented.
                  listeners?.onMouseDown?.(event)
                  keepPaneFocusPressProps.onMouseDown(event)
                }}
                type="button"
                className="peer absolute inset-0 rounded-md enabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                aria-label={fold.label}
                aria-expanded={!fold.collapsed}
                disabled={fold.disabled}
                data-sidebar-section-fold={sectionId}
                onClick={(event) => {
                  animateSidebarSectionFold(event.currentTarget, fold.onToggle)
                  // A clicked header must not keep focus once the pointer leaves.
                  if (event.detail > 0) {
                    event.currentTarget.blur()
                  }
                }}
              />
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" sideOffset={6}>
              {fold.tooltip ?? fold.label}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <span
          className={cn(
            'min-w-0 truncate select-none pl-2 text-xs font-semibold text-muted-foreground/80',
            !projectHeader && 'pr-0.5',
            fold && 'pointer-events-none'
          )}
          data-sidebar-section-title={sectionId}
          title={projectHeader && !fold ? title : undefined}
        >
          {title}
        </span>
        {showChevron ? (
          <SidebarSectionFoldChevron collapsed={fold.collapsed} compact={projectHeader} />
        ) : null}
        {titleAccessory}
        {summary}
      </div>
      {actions == null ? null : <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  )
  return <SidebarSectionContextMenu section={customizeSection}>{header}</SidebarSectionContextMenu>
}
