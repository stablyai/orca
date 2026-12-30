import React from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  KanbanSquare,
  Map as MapIcon,
  RotateCcw,
  Table as TableIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  isRenderableProjectViewLayout,
  type GitHubProjectViewSummary
} from '#shared/github/projects/project-types'
import type { ProjectViewDropPlacement } from '#shared/github/projects/project-view-order'
import { useProjectViewTabDrag } from './use-project-view-tab-drag'

const ORCA_FEATURE_REQUEST_URL = 'https://github.com/stablyai/orca/issues/new'

export function ProjectViewTabStrip({
  views,
  activeViewId,
  hasCustomOrder,
  onPick,
  onReorder,
  onResetOrder
}: {
  views: GitHubProjectViewSummary[]
  activeViewId: string | null
  hasCustomOrder: boolean
  onPick: (viewId: string) => void
  onReorder: (nextViewIds: string[]) => void
  onResetOrder: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const drag = useProjectViewTabDrag({ views, onReorder })
  const handleResetOrder = (): void => {
    drag.clearPendingOrder()
    onResetOrder()
  }
  const resetLabel = t('projectViews.tabs.resetOrder', 'Reset to GitHub order')
  const modifierKey = getShortcutPlatform() === 'darwin' ? 'Option' : 'Alt'
  const reorderHint = t(
    'projectViews.tabs.reorderHint',
    'Drag to reorder, or press {{modifier}} with the Left and Right arrow keys.',
    { modifier: modifierKey }
  )

  return (
    <div className="flex min-h-[41px] min-w-0 flex-none items-end bg-muted/20">
      <div
        className="project-view-tab-strip flex min-w-0 flex-1 items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-border/50 px-3 pt-3"
        onDragOver={drag.handleStripDragOver}
        onDrop={drag.handleStripDrop}
        onDragLeave={drag.handleStripDragLeave}
      >
        {views.map((view, index) => (
          <ProjectViewTab
            key={view.id}
            view={view}
            active={view.id === activeViewId}
            canReorder={drag.canReorder}
            canMoveLeft={index > 0}
            canMoveRight={index < views.length - 1}
            hasCustomOrder={hasCustomOrder}
            dragging={drag.draggingViewId === view.id}
            dropPlacement={drag.dropTarget?.viewId === view.id ? drag.dropTarget.placement : null}
            reorderHint={reorderHint}
            resetLabel={resetLabel}
            registerFocusElement={drag.registerTabFocusElement}
            onPick={onPick}
            onMoveByOffset={drag.moveTabByOffset}
            onResetOrder={handleResetOrder}
            onDragStart={drag.handleTabDragStart}
            onDragOver={drag.handleTabDragOver}
            onDrop={drag.handleTabDrop}
            onDragEnd={drag.clearDragState}
          />
        ))}
      </div>
      {drag.canReorder && hasCustomOrder ? (
        <div className="flex flex-none items-center self-stretch border-b border-border/50 pr-2 pt-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={resetLabel}
                onClick={handleResetOrder}
              >
                <RotateCcw />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {resetLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}
    </div>
  )
}

function ProjectViewTab({
  view,
  active,
  canReorder,
  canMoveLeft,
  canMoveRight,
  hasCustomOrder,
  dragging,
  dropPlacement,
  reorderHint,
  resetLabel,
  registerFocusElement,
  onPick,
  onMoveByOffset,
  onResetOrder,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: {
  view: GitHubProjectViewSummary
  active: boolean
  canReorder: boolean
  canMoveLeft: boolean
  canMoveRight: boolean
  hasCustomOrder: boolean
  dragging: boolean
  dropPlacement: ProjectViewDropPlacement | null
  reorderHint: string
  resetLabel: string
  registerFocusElement: (viewId: string, node: HTMLElement | null) => void
  onPick: (viewId: string) => void
  onMoveByOffset: (viewId: string, offset: -1 | 1, restoreFocus: boolean) => void
  onResetOrder: () => void
  onDragStart: (viewId: string, event: React.DragEvent<HTMLDivElement>) => void
  onDragOver: (viewId: string, event: React.DragEvent<HTMLDivElement>) => void
  onDrop: (viewId: string, event: React.DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const supported = isRenderableProjectViewLayout(view.layout)
  const layoutLabel =
    view.layout === 'BOARD_LAYOUT'
      ? t('projectViews.layout.board', 'Board')
      : view.layout === 'ROADMAP_LAYOUT'
        ? t('projectViews.layout.roadmap', 'Roadmap')
        : view.layout === 'TABLE_LAYOUT'
          ? t('projectViews.layout.table', 'Table')
          : formatUnknownLayout(view.layout)
  const Icon =
    view.layout === 'BOARD_LAYOUT'
      ? KanbanSquare
      : view.layout === 'ROADMAP_LAYOUT'
        ? MapIcon
        : TableIcon

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (!canReorder || !event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onMoveByOffset(view.id, event.key === 'ArrowLeft' ? -1 : 1, true)
  }

  const button = (
    <button
      ref={supported ? (node) => registerFocusElement(view.id, node) : undefined}
      type="button"
      disabled={!supported}
      aria-description={supported && canReorder ? reorderHint : undefined}
      onClick={() => onPick(view.id)}
      onKeyDown={supported ? handleKeyDown : undefined}
      title={
        supported
          ? view.name
          : t(
              'auto.components.github.project.ProjectViewWrapper.2edf5e7e77',
              "{{value0}} — Orca doesn't support {{value1}} project views yet. File a feature request at {{value2}}.",
              { value0: view.name, value1: layoutLabel, value2: ORCA_FEATURE_REQUEST_URL }
            )
      }
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-md border-x border-t px-3 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring',
        active
          ? '-mb-px border-border/60 bg-background text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-background/40 hover:text-foreground',
        supported && canReorder && 'cursor-grab active:cursor-grabbing',
        !supported &&
          'pointer-events-none cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground'
      )}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={cn(active && 'font-medium')}>{view.name}</span>
    </button>
  )

  const content = supported ? (
    button
  ) : (
    <UnsupportedProjectViewTab
      view={view}
      layoutLabel={layoutLabel}
      canReorder={canReorder}
      reorderHint={reorderHint}
      registerFocusElement={registerFocusElement}
      onKeyDown={handleKeyDown}
    >
      {button}
    </UnsupportedProjectViewTab>
  )

  const tabSlot = (
    <div
      data-project-view-tab-id={view.id}
      draggable={canReorder}
      onDragStart={(event) => onDragStart(view.id, event)}
      onDragOver={(event) => onDragOver(view.id, event)}
      onDrop={(event) => onDrop(view.id, event)}
      onDragEnd={onDragEnd}
      className={cn('relative flex shrink-0 items-end select-none', dragging && 'opacity-50')}
    >
      {dropPlacement === 'before' ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0.5 -left-0.75 z-10 w-0.5 rounded-full bg-ring"
        />
      ) : null}
      {content}
      {dropPlacement === 'after' ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0.5 -right-0.75 z-10 w-0.5 rounded-full bg-ring"
        />
      ) : null}
    </div>
  )

  if (!canReorder) {
    return tabSlot
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{tabSlot}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={!canMoveLeft}
          onSelect={() => onMoveByOffset(view.id, -1, false)}
        >
          <ArrowLeft />
          {t('projectViews.tabs.moveLeft', 'Move left')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!canMoveRight}
          onSelect={() => onMoveByOffset(view.id, 1, false)}
        >
          <ArrowRight />
          {t('projectViews.tabs.moveRight', 'Move right')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!hasCustomOrder} onSelect={onResetOrder}>
          <RotateCcw />
          {resetLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function UnsupportedProjectViewTab({
  view,
  layoutLabel,
  canReorder,
  reorderHint,
  registerFocusElement,
  onKeyDown,
  children
}: {
  view: GitHubProjectViewSummary
  layoutLabel: string
  canReorder: boolean
  reorderHint: string
  registerFocusElement: (viewId: string, node: HTMLElement | null) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const message = t(
    'projectViews.unsupported.layoutNotSupported',
    "Orca doesn't support {{layout}} project views yet.",
    { layout: layoutLabel }
  )
  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>
        <span
          ref={(node) => registerFocusElement(view.id, node)}
          tabIndex={0}
          aria-label={t(
            'auto.components.github.project.ProjectViewWrapper.55de4fb57a',
            '{{value0}}. {{value1}} File a feature request at {{value2}}.',
            { value0: view.name, value1: message, value2: ORCA_FEATURE_REQUEST_URL }
          )}
          aria-description={canReorder ? reorderHint : undefined}
          onKeyDown={onKeyDown}
          className={cn(
            'inline-flex shrink-0 rounded-t-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            canReorder ? 'cursor-grab active:cursor-grabbing' : 'cursor-not-allowed'
          )}
        >
          {children}
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" sideOffset={8} className="w-72">
        <div className="space-y-2">
          <p className="text-xs leading-5 text-muted-foreground">
            {message}{' '}
            {t(
              'projectViews.unsupported.switchLayout',
              'Switch to a Table, Board, or Roadmap view to work with this project in Orca.'
            )}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={(event) => openAppHttpLink(ORCA_FEATURE_REQUEST_URL, { event })}
          >
            {t(
              'auto.components.github.project.ProjectViewWrapper.4d2a77a119',
              'File feature request'
            )}
            <ExternalLink className="size-3" />
          </Button>
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

function formatUnknownLayout(layout: string): string {
  const base = layout
    .replace(/_LAYOUT$/, '')
    .replaceAll('_', ' ')
    .toLowerCase()
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : layout
}
