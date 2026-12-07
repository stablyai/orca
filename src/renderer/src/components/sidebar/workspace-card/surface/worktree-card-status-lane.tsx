import { useHasSleepingMail } from '@/attention/sleeping-mail-worktrees'
import { useWorktreeHasHeldBrowserPrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import React from 'react'

import { cn } from '@/lib/class-names'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { useWslHostOffForRepo } from '../review/use-wsl-host-off-review'
import { WorktreeCardStatusSlot } from './WorktreeCardStatusSlot'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import {
  useWorktreeCardLineageLaneStatus,
  useWorktreeCardRolledUpUnread
} from './worktree-card-title-status'

/** The card's leading status lane: activity, review and the unread toggle or dot. */
export function WorktreeCardStatusLane({
  card,
  showUnreadAction
}: {
  card: WorktreeCardController
  showUnreadAction: boolean
}): React.JSX.Element {
  const isWindowMarker = Boolean(card.windowMarkerOwnerKey || card.windowMarkerLabel)
  const sleepingMail = useHasSleepingMail(card.worktree.id)
  const hasHeldBrowserPrompt = useWorktreeHasHeldBrowserPrompt(card.worktree.id)
  const reviewStale = useWslHostOffForRepo(card.repo)
  // The dot also speaks for its agents and collapsed child workspaces.
  const rolledUpUnread = useWorktreeCardRolledUpUnread()
  const lineageStatus = useWorktreeCardLineageLaneStatus()

  if (isWindowMarker) {
    const showCompactGlyph = card.compactCards && Boolean(card.windowMarkerOwnerKey)
    return (
      <div
        className={cn(
          'flex shrink-0 justify-center',
          card.newCardStyle
            ? 'mr-1 w-5 items-center'
            : showCompactGlyph
              ? 'w-4 items-center'
              : 'w-4 items-start pt-[2px]',
          card.affiliateListMode && 'px-1'
        )}
        data-worktree-card-status-slot=""
      >
        {showCompactGlyph && card.windowMarkerOwnerKey ? (
          <WindowMarkerBadge windowKey={card.windowMarkerOwnerKey} variant="icon" />
        ) : null}
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex shrink-0 justify-center',
        card.newCardStyle ? 'mr-1 w-5 items-center' : 'items-start pt-[2px]',
        card.affiliateListMode && 'px-1'
      )}
      data-worktree-card-status-slot=""
    >
      <WorktreeCardStatusSlot
        worktreeId={card.worktree.id}
        showStatus={card.showStatus}
        showUnreadAction={showUnreadAction}
        isUnread={card.worktree.isUnread || rolledUpUnread || sleepingMail}
        hasHeldBrowserPrompt={hasHeldBrowserPrompt}
        lineageStatus={lineageStatus}
        unreadTooltip={card.unreadTooltip}
        onPointerDown={card.stopQuickActionPointerPropagation}
        onToggleUnread={card.handleToggleUnreadQuick}
        prDisplay={card.statusLaneReview}
        reviewChecks={card.reviewChecks.total > 0 ? card.reviewChecks : undefined}
        newCardStyle={card.newCardStyle}
        hasBranchIdentity={Boolean(card.branchIdentityDisplay)}
        reviewStale={reviewStale}
        isWindowMarker={false}
      />
    </div>
  )
}
