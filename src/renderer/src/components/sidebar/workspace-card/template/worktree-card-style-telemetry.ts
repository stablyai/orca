import { track } from '@/diagnostics/telemetry/telemetry'
import type { EventProps } from '../../../../../../shared/telemetry/telemetry-event-classification'
import type { WorktreeCardStyle } from '@/store/appearance/worktree-card-style'

export type WorktreeCardStyleChangeSource = EventProps<'worktree_card_style_changed'>['source']
type WorktreeCardsIntroAction = EventProps<'worktree_cards_intro_action'>['action']
export type WorktreeCardsIntroFromStyle = EventProps<'worktree_cards_intro_action'>['from_style']
type TelemetryWorktreeCardStyle = EventProps<'worktree_card_style_changed'>['style']

let displayInteracted = false

export function noteCardDisplayInteraction(): void {
  displayInteracted = true
}

export function trackWorktreeCardsIntroAction(
  action: WorktreeCardsIntroAction,
  switchPosition: TelemetryWorktreeCardStyle,
  fromStyle: WorktreeCardsIntroFromStyle,
  folderOnly?: boolean
): void {
  if (action === 'shown') {
    displayInteracted = false
  }
  track('worktree_cards_intro_action', {
    action,
    switch_position: switchPosition,
    from_style: fromStyle,
    ...(folderOnly !== undefined
      ? { folder_only: folderOnly, display_interacted: displayInteracted }
      : {})
  })
}

export function trackWorktreeCardStyleChanged(
  style: WorktreeCardStyle,
  source: WorktreeCardStyleChangeSource
): void {
  track('worktree_card_style_changed', { style, source })
}
