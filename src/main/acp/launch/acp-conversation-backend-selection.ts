/** What a conversation backend's cursor records of the chat's model selection. */
export type AcpConversationBackendSelection = {
  /** Whether the cursor recorded its MCP servers: a takeover over one that didn't is the one-time
   *  migration to recording them, not a change of servers. */
  recordsMcpServers?(cursor: string | undefined): boolean
  /** The model a cursor recorded, and the one a paused or unconfirmed chat still owes. */
  recordedSelection?(cursor: string | undefined): {
    model?: string
    intended?: { model: string; effort?: string }
  }
  /** The cursor with the owed model set, or cleared by null; undefined when that changes nothing. */
  withIntendedModel?(
    cursor: string | undefined,
    intended: { model: string; effort?: string } | null
  ): string | undefined
}
