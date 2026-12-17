import React from 'react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { Translate } from '@/i18n/use-translate'
import type { TerminalTabAttentionBadge } from './terminal-tab-activity-status'

/** A tab's attention badge drawn small, for rows that list tabs outside the strip. */
export function TerminalTabAttentionBadgeGlyph({
  badge
}: {
  badge: TerminalTabAttentionBadge
}): React.JSX.Element {
  if (badge === 'unread') {
    return <FilledBellIcon className="size-2.5 text-amber-500 drop-shadow-sm" />
  }
  return <AgentStateDot state={badge} size="sm" title={null} />
}

export function terminalTabAttentionBadgeLabel(
  badge: TerminalTabAttentionBadge,
  t: Translate
): string {
  return badge === 'unread'
    ? // The tab strip's label for the same unread signal.
      t('auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea', 'Unread agent completion')
    : getWorktreeStatusLabel(badge)
}
