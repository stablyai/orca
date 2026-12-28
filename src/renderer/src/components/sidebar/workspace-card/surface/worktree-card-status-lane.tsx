import { useHasSleepingMail } from '@/attention/sleeping-mail-worktrees'
import { useWorktreeHasHeldBrowserPrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import React from 'react'

import { cn } from '@/lib/class-names'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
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
    return (
      <div
        className={cn(
          'flex shrink-0 justify-center',
          card.newCardStyle ? 'mr-1 w-5 items-center' : 'w-4 items-center',
          card.affiliateListMode && 'px-1'
        )}
        data-worktree-card-status-slot=""
      />
    )
  }

  return (
    <div
      className={cn(
        'flex shrink-0 justify-center',
        card.newCardStyle ? 'mr-1 w-5 items-center' : 'items-start pt-[2px]',
        card.affiliateListMode && 'px-1',
        // Compact centers this on a lone title; rows below the title must not lift it.
        card.compactCards && !card.newCardStyle && card.threadRows && 'pt-[3px]'
      )}
      data-worktree-card-status-slot=""
    >
      <WorktreeCardStatusSlot
        worktreeId={card.worktree.id}
        hostId={getWorktreeExecutionHostId(card.worktree, card.repo)}
        createdAt={card.worktree.createdAt}
        instanceId={card.worktree.instanceId}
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
        isMainWorktree={card.worktree.isMainWorktree}
        reviewStale={reviewStale}
      />
    </div>
  )
}
