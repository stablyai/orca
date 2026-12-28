/** The chat a fork was copied from, saved on the fork's record. */
export type AgentSessionForkedFrom = {
  sessionId: string
  /** The source response whose turn the fork copied through. */
  itemId: string
  /** Where the inherited history ends in this chat's own journal. */
  childBoundary: { kind: 'item'; itemId: string } | { kind: 'start' }
  /** Saved under the source's shown name; absent on forks older builds titled "<source> fork". */
  plainName?: true
  /** Only a native side fork has this lifetime. Other forks stay reopenable. */
  sideChat?: 'open' | 'closed'
  /** The fork runs a fresh agent session that its first message hands the inherited history. */
  portable?: true
  /** The source had live scheduled tasks when copied; they stay with it. */
  sourceKeepsSchedules?: true
}
