import {
  AgentJournalBotUsageOwnerSchema,
  type AgentJournalBotUsageOwner
} from '../../journal/agent-journal-bot-usage-owner'

/** The chat a fork was copied from, saved on the fork's record. */
export type AgentSessionForkedFrom = {
  sessionId: string
  /** The source response whose turn the fork copied through. */
  itemId: string
  /** Where the inherited history ends in this chat's own journal. */
  childBoundary: { kind: 'item'; itemId: string } | { kind: 'start' }
  /** Saved under the source's shown name; absent on forks older builds titled "<source> fork". */
  plainName?: true
  /** The fork runs a fresh agent session that its first message hands the inherited history. */
  portable?: true
  botUsageOwner?: AgentJournalBotUsageOwner
  /** The source had live scheduled tasks when copied; they stay with it. */
  sourceKeepsSchedules?: true
}

export function hasValidForkBotUsageOwner(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('botUsageOwner' in value)) {
    return true
  }
  return (
    value.botUsageOwner === undefined ||
    AgentJournalBotUsageOwnerSchema.safeParse(value.botUsageOwner).success
  )
}
