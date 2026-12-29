import { agentTurnHitUsageLimit } from '../../../src/shared/agent-status/lifecycle/agent-turn-usage-limit'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobilePalette } from '../theme/mobile-theme'
import { agentStatusGroup, type AgentListRow } from './agent-list-rows'

/** What a Threads row's right-hand slot holds: one word, nothing while its ring says "now", else its time. */
export type AgentRowSlot = 'failed' | 'limited' | 'stopped' | 'working' | 'time'

/** A failed turn that hit the account's usage limit is only waiting, so it says so, as on desktop. */
export function agentRowSlot(row: AgentListRow): AgentRowSlot {
  if (row.dotState === 'failed') {
    return agentTurnHitUsageLimit(row.entry.agent.mainAgent?.failure) ? 'limited' : 'failed'
  }
  if (row.dotState === 'interrupted') {
    return 'stopped'
  }
  return agentStatusGroup(row.dotState) === 'working' ? 'working' : 'time'
}

export function agentRowSlotWord(
  slot: AgentRowSlot,
  t: Translate,
  colors: MobilePalette
): { text: string; color: string } | null {
  switch (slot) {
    case 'failed':
      return { text: t('agents.sections.failed', 'Failed'), color: colors.statusRed }
    case 'limited':
      return { text: t('agents.sections.limited', 'Limited'), color: colors.agentQuestionText }
    case 'stopped':
      return { text: t('agents.sections.stopped', 'Stopped'), color: colors.textMuted }
    case 'working':
    case 'time':
      return null
  }
}
