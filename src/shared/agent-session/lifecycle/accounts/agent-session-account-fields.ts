import type { AgentSessionProviderSwitchFields } from '../provider-switch/agent-session-provider-switch'

export type AgentSessionSwitchAndAccountFields = AgentSessionProviderSwitchFields & {
  /** Optional host-written construction observation; checked independently of record readability. */
  acquiredAccount?: unknown
  /** The saved Claude account this chat runs on in place of its project's or group's; read
   *  through `sessionClaudeAccountBinding`, which drops a malformed one. Absent follows the project. */
  claudeAccount?: unknown
  /** How many times the person picked this chat's own account; never reset, so each pick has
   *  its own number. */
  claudeAccountPicks?: unknown
  /** The pick still owed: kept until no agent runs on the old account, so a send after a restart
   *  still replaces it. Settling clears only the pick a pass observed. */
  claudeAccountRepick?: unknown
}
