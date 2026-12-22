import type { ClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-account-binding'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export type StructuredAccountHomeContext = {
  launchEnv: NodeJS.ProcessEnv
  location?: AgentSessionExecutionLocation | null
  /** The chat's own Claude account, which wins over its project's. */
  claudeAccount?: ClaudeAccountBinding | null
}
