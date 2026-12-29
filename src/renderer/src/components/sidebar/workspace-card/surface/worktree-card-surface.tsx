import React from 'react'
import { BOT_ROW_END_CLASS_NAME } from '@/components/bots/sidebar/rows/BotRowText'
import { LoaderCircle } from 'lucide-react'

import { cn } from '@/lib/class-names'
import { WINDOW_MARKER_ROW_SURFACE_CLASS_NAME } from '@/components/window-ownership/WindowMarkerBadge'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { useIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import {
  getWorktreeCardFrameGeometry,
  WORKTREE_CARD_SURFACE_CLASS_NAME
} from './worktree-card-frame-geometry'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from '../template/default-workspace-card'
import { renderWorkspaceCardTemplate } from '../template/render-workspace-card-template'
import { WorktreeCardTitleStatusProvider } from './worktree-card-title-status'
import { useIsRowHiddenBySidebarFilters } from '../../worktree-list/listing/filter-hidden-rows-context'
import { FilterHiddenBadge } from '../../filter-hidden-badge'
import { SharedHomeThreads, useSplitsIntoThreads } from '../../threads/unified/SharedHomeThreads'
import { TabCards } from '../../threads/unified/TabCards'
import { useCardThreadRows } from '../../threads/unified/use-card-thread-rows'
import { useIsUnnamedThread } from '../../threads/unified/use-thread-home-tabs'
import { agentThreadName } from '../../threads/unified/unnamed-thread-name'
import { WORKTREE_CARD_SURFACE_LEFT_INSET } from '../../worktree-list/rows/indentation'

let contentObserver: ResizeObserver | undefined

// Observe the natural content size so TanStack can measure the animated row independently.
function observeCardContent(content: HTMLDivElement | null): (() => void) | undefined {
  if (!content?.closest('[data-worktree-virtual-row]') || typeof ResizeObserver === 'undefined') {
    return
  }
  contentObserver ??= new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize[0]?.blockSize
      if (height) {
        target.parentElement?.style.setProperty('--worktree-card-content-height', `${height}px`)
      }
    }
  })
  const observer = contentObserver
  observer.observe(content, { box: 'border-box' })
  return () => observer.unobserve(content)
}

// A nested agent grid already animates each frame. Let the card follow its natural size.
function trackGridTransition(event: React.TransitionEvent<HTMLDivElement>): void {
  if (
    event.nativeEvent.propertyName === 'grid-template-rows' &&
    event.target instanceof HTMLElement
  ) {
    event.target.toggleAttribute('data-card-expanding', event.type === 'transitionrun')
  }
}

type CardSurfaceProps = { card: WorktreeCardController }

export function WorktreeCardSurface({ card }: CardSurfaceProps): React.JSX.Element {
  return card.settings?.experimentalUnifiedSidebar === true ? (
    <UnifiedCardSurface card={card} />
  ) : (
    <CardSurface card={card} />
  )
}

const drawTabCard = (card: WorktreeCardController): React.JSX.Element => <CardSurface card={card} />

function UnifiedCardSurface({ card }: CardSurfaceProps): React.JSX.Element {
  const ownCard = <UnifiedCard card={card} />
  return useSplitsIntoThreads(card) ? (
    <SharedHomeThreads card={card} drawTab={drawTabCard} fallback={ownCard} />
  ) : (
    ownCard
  )
}

function UnifiedCard({ card }: CardSurfaceProps): React.JSX.Element {
  const threadRows = useCardThreadRows(card)
  const unnamed = useIsUnnamedThread(card.worktree)
  if (threadRows?.replacesTitle) {
    return <TabCards card={card} rows={threadRows} draw={drawTabCard} />
  }
  const [agent] = card.inlineAgentRows
  const name = unnamed && agent ? agentThreadName(agent.entry) : null
  return (
    <CardSurface
      card={
        threadRows || name
          ? {
              ...card,
              ...(threadRows ? { threadRows } : {}),
              ...(name ? { visibleCardTitle: name } : {})
            }
          : card
      }
    />
  )
}

function CardSurface({ card }: CardSurfaceProps): React.JSX.Element {
  const {
    worktree,
    selectedWorktrees,
    onAssignWorkspaceStatus,
    affiliateListMode,
    isActiveSurface,
    activeSurfaceVariant,
    isMultiSelected,
    revealHighlight,
    revealHighlightTone,
    flushSurface,
    isLineageDropTarget,
    nativeDragEnabled,
    lineageChildren,
    lineageChildrenStyle,
    newCardStyle,
    titleRenaming,
    isDeleting,
    isRuntimeDisconnected,
    isQueuedForDeletion,
    deleteLabel,
    handleClick,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handleDragStart,
    handleDragEnd,
    handleContextMenuSelect,
    contentIndent,
    windowMarkerLabel,
    windowMarkerOwnerKey
  } = card
  const isWindowMarker = Boolean(windowMarkerOwnerKey || windowMarkerLabel)
  // Only a terminal can sleep; a thread that is just a file or page has nothing to wake.
  const tabs = card.tab ? [card.tab.tab] : card.threadRows?.tabs
  const nothingToWake =
    !!tabs?.length && tabs.every(({ contentType }) => contentType !== 'terminal')
  const isSleeping = useIsSleepingWorktree(worktree.id) && !isWindowMarker && !nothingToWake
  const hiddenByFilters = useIsRowHiddenBySidebarFilters(worktree)
  const { newCardStyleV2 } = card
  const geometryFor = (statusLane: boolean) =>
    getWorktreeCardFrameGeometry({
      flushSurface,
      contentIndent,
      statusLane,
      newCardStyle: newCardStyleV2
    })
  const { content: templateContent, frame } = renderWorkspaceCardTemplate(
    card,
    DEFAULT_WORKSPACE_CARD_TEMPLATE,
    (templateFrame) => {
      const { parentContentMarginLeft } = geometryFor(templateFrame.statusLane)
      return {
        ref: observeCardContent,
        style:
          parentContentMarginLeft < 0 ? { marginLeft: `${parentContentMarginLeft}px` } : undefined
      }
    }
  )
  const parentCardContent =
    newCardStyle || isWindowMarker ? (
      // One roll-up per card feeds the status lane, the title and the title's right-hand slot.
      <WorktreeCardTitleStatusProvider card={card} sleeping={isSleeping}>
        {templateContent}
      </WorktreeCardTitleStatusProvider>
    ) : (
      templateContent
    )
  const { cardStyle } = geometryFor(frame.statusLane)
  const titleOnlyCard = frame.singleLine

  const cardBody = (
    <div
      className={cn(
        WORKTREE_CARD_SURFACE_CLASS_NAME,
        'flex flex-col',
        // A bot's line is as tall as its chat's row.
        titleOnlyCard
          ? card.compactLine
            ? 'py-px'
            : card.tab?.minimalList === false
              ? 'pt-1.25 pb-1.5'
              : 'py-2'
          : newCardStyleV2
            ? 'py-1.5'
            : 'pt-1.25 pb-1.5',
        card.compactLine
          ? BOT_ROW_END_CLASS_NAME.card
          : newCardStyleV2 && !frame.statusLane && 'pr-2',
        flushSurface && 'w-[calc(100%-0.25rem)]',
        // Navigation updates the live attribute before React; it must own the complete active style.
        isLineageDropTarget
          ? 'border-worktree-sidebar-foreground/40 bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground ring-1 ring-inset ring-worktree-sidebar-ring/60'
          : isWindowMarker
            ? WINDOW_MARKER_ROW_SURFACE_CLASS_NAME
            : !isActiveSurface && 'worktree-sidebar-card-hover',
        isActiveSurface && isMultiSelected && 'ring-1 ring-worktree-sidebar-ring/35',
        revealHighlight && [
          'scroll-to-current-workspace-reveal-highlight',
          revealHighlightTone === 'ai' && 'scroll-to-current-workspace-reveal-highlight--ai'
        ],
        titleRenaming && '!border-transparent !bg-transparent !shadow-none !ring-0',
        isDeleting && 'opacity-50 grayscale cursor-not-allowed',
        // Dim disconnected runtimes only; ancestor opacity would make the SSH control’s error tint/spinner illegible.
        isRuntimeDisconnected && !isDeleting && !isWindowMarker && 'opacity-60',
        // Listed only because it is active; the dashed edge and badge say the filters hide it.
        hiddenByFilters && 'border-dashed'
      )}
      data-worktree-card-surface="true"
      data-worktree-card-marker={isWindowMarker ? 'true' : undefined}
      data-worktree-owner-window={windowMarkerOwnerKey ?? undefined}
      data-worktree-card-v2={newCardStyleV2 ? '' : undefined}
      data-worktree-card-single-line={titleOnlyCard || undefined}
      data-worktree-card-active={
        !isWindowMarker && isActiveSurface && !isLineageDropTarget
          ? activeSurfaceVariant
          : undefined
      }
      data-worktree-card-selected={
        (isMultiSelected && !isActiveSurface && !isLineageDropTarget) || undefined
      }
      data-worktree-lineage-drop-target={isLineageDropTarget || undefined}
      data-worktree-filter-hidden={hiddenByFilters || undefined}
      data-worktree-card-menu-open={card.detailsHoverControl.contextMenuOpen ? 'true' : undefined}
      onClick={handleClick}
      onPointerDown={affiliateListMode ? undefined : handlePointerDown}
      onPointerEnter={affiliateListMode ? undefined : handlePointerEnter}
      onPointerLeave={affiliateListMode ? undefined : handlePointerLeave}
      draggable={!affiliateListMode && nativeDragEnabled && !isDeleting && !titleRenaming}
      onDragStart={!affiliateListMode && nativeDragEnabled ? handleDragStart : undefined}
      onDragEnd={!affiliateListMode && nativeDragEnabled ? handleDragEnd : undefined}
      aria-busy={isDeleting}
      style={cardStyle}
    >
      {isDeleting && (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-background/50 backdrop-blur-[1px]">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-background px-3 py-1 text-[11px] font-medium text-foreground shadow-sm border border-border/50">
            {!isQueuedForDeletion ? (
              <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
            ) : null}
            {deleteLabel}
          </div>
        </div>
      )}
      <div
        className="worktree-card-content"
        onTransitionRun={trackGridTransition}
        onTransitionCancel={trackGridTransition}
        onTransitionEnd={trackGridTransition}
        data-worktree-sleeping-dim={
          newCardStyle && !card.compactLine && isSleeping && !isDeleting ? '' : undefined
        }
      >
        {parentCardContent}
      </div>
      {hiddenByFilters ? (
        <div className="flex px-2 pt-1">
          <FilterHiddenBadge withTooltip />
        </div>
      ) : null}
    </div>
  )

  const cardTrigger = affiliateListMode ? (
    cardBody
  ) : (
    <WorktreeContextMenu
      worktree={worktree}
      selectedWorktrees={selectedWorktrees}
      onContextMenuSelect={handleContextMenuSelect}
      onAssignWorkspaceStatus={onAssignWorkspaceStatus}
      onOpenChange={card.detailsHoverControl.setContextMenuOpen}
      windowMarker={isWindowMarker}
    >
      {cardBody}
    </WorktreeContextMenu>
  )

  const parentPaddingLeft = cardStyle?.paddingLeft ?? 0
  const childMarginLeft = lineageChildrenStyle?.marginLeft ?? 0
  // A descendant starts where it did inside the parent surface, but its box now spans the row.
  const fullWidthChildMarginLeft = `calc(${WORKTREE_CARD_SURFACE_LEFT_INSET}px + ${parentPaddingLeft} + ${childMarginLeft})`

  return (
    <>
      {cardTrigger}
      {lineageChildren ? (
        <div
          className={cn(
            'relative space-y-1 has-[>[data-slot=collapsible]]:mt-0',
            newCardStyle ? 'mt-1.5' : 'mt-3'
          )}
          data-worktree-lineage-children=""
          style={{
            marginLeft: fullWidthChildMarginLeft,
            width: `calc(100% - ${fullWidthChildMarginLeft})`
          }}
        >
          {lineageChildren}
        </div>
      ) : null}
    </>
  )
}
