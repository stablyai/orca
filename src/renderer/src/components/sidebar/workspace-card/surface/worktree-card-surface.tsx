import React from 'react'
import { LoaderCircle } from 'lucide-react'

import { cn } from '@/lib/class-names'
import { WINDOW_MARKER_ROW_SURFACE_CLASS_NAME } from '@/components/window-ownership/WindowMarkerBadge'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { useIsSleepingWorktree } from '../../workspace-actions/sleep/use-worktree-sleep-state'
import { useHasSleepingMail } from '@/attention/sleeping-mail-worktrees'
import {
  getWorktreeCardFrameGeometry,
  WORKTREE_CARD_SURFACE_CLASS_NAME
} from './worktree-card-frame-geometry'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { DEFAULT_WORKSPACE_CARD_TEMPLATE } from '../template/default-workspace-card'
import { renderWorkspaceCardTemplate } from '../template/render-workspace-card-template'
import {
  useWorktreeCardRolledUpUnread,
  WorktreeCardTitleStatusProvider
} from './worktree-card-title-status'
import { WORKTREE_CARD_SURFACE_LEFT_INSET } from '../../worktree-list/rows/indentation'

// Mix tokens for background-independent dimming; scope to the parent so awake children stay bright.
// Toggle the attributes, not the wrapper: waking or reading must not remount the title mid-rename.
function WorktreeCardReadDim({
  worktreeId,
  ownUnread,
  countSleepingMail,
  sleeping,
  dimRead,
  children
}: {
  worktreeId: string
  ownUnread: boolean
  countSleepingMail: boolean
  sleeping: boolean
  dimRead: boolean
  children: React.ReactNode
}): React.JSX.Element {
  // PR focused cards show held mail as the lane's unread dot; Minimal already rolls it into unread.
  const sleepingMail = useHasSleepingMail(worktreeId, countSleepingMail)
  // Unread stays at full brightness, even asleep, so it stands out against dimmed read cards.
  const unread = useWorktreeCardRolledUpUnread() || ownUnread || sleepingMail
  return (
    <div
      data-worktree-sleeping-dim={sleeping && !unread ? '' : undefined}
      data-worktree-read-dim={dimRead && !sleeping && !unread ? '' : undefined}
    >
      {children}
    </div>
  )
}

export function WorktreeCardSurface({ card }: { card: WorktreeCardController }): React.JSX.Element {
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
  const isSleeping = useIsSleepingWorktree(worktree.id) && !isWindowMarker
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
      return parentContentMarginLeft < 0
        ? { style: { marginLeft: `${parentContentMarginLeft}px` } }
        : undefined
    }
  )
  const parentCardContent = newCardStyle ? (
    // One roll-up per card feeds the status lane, the title and the title's right-hand slot.
    <WorktreeCardTitleStatusProvider card={card} sleeping={isSleeping}>
      <WorktreeCardReadDim
        worktreeId={worktree.id}
        ownUnread={card.showUnreadEmphasis && !isWindowMarker}
        countSleepingMail={!newCardStyleV2 && !isWindowMarker}
        sleeping={isSleeping && !isDeleting}
        dimRead={!isActiveSurface && !isDeleting && !isWindowMarker}
      >
        {templateContent}
      </WorktreeCardReadDim>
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
            : 'py-2'
          : newCardStyleV2
            ? 'py-1.5'
            : 'pt-1.25 pb-1.5',
        newCardStyleV2 && !frame.statusLane && 'pr-2',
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
        isRuntimeDisconnected && !isDeleting && !isWindowMarker && 'opacity-60'
      )}
      data-worktree-card-surface="true"
      data-worktree-card-marker={isWindowMarker ? 'true' : undefined}
      data-worktree-owner-window={windowMarkerOwnerKey ?? undefined}
      data-worktree-card-v2={newCardStyleV2 ? '' : undefined}
      data-worktree-card-v2-active-paint={card.v2ActivePaint ? '' : undefined}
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
      {parentCardContent}
    </div>
  )

  const cardTrigger =
    affiliateListMode || isWindowMarker ? (
      cardBody
    ) : (
      <WorktreeContextMenu
        worktree={worktree}
        selectedWorktrees={selectedWorktrees}
        onContextMenuSelect={handleContextMenuSelect}
        onAssignWorkspaceStatus={onAssignWorkspaceStatus}
        onOpenChange={card.detailsHoverControl.setContextMenuOpen}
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
          className={cn('relative space-y-1', newCardStyle ? 'mt-1.5' : 'mt-3')}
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
