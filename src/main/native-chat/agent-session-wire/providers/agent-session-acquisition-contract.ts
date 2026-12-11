import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { AgentSessionProcessIdentity } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export type AgentSessionAcquisition = {
  accessAccountId?: string | null
  accountRecipe?: ClaudeAccountRecipe
  process: AgentSessionProcessIdentity
  /** Spawn-time handles only; protocol handles come from open. */
  link?: AgentSessionProviderHandleLink
  /** Exact host-local child identity, even when acquisitions reuse a durable fence. */
  acquisitionGeneration: string
  /** The account home this child launched under, when its launch follows the selection. */
  accountHome?: AgentSessionAccountHome
  /** The home a chat with no conversation yet moved to at this launch, which it keeps. */
  movedAccountHome?: AgentSessionAccountHome
  /** Which saved account this child launched on, when the home alone cannot say. */
  accountKey?: string
  /** Billing/auth identity when distinct from accountKey. */
  launchedAccountId?: string
}
