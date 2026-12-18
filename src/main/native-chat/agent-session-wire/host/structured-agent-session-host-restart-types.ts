import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { RestartSelection } from '../providers/structured-agent-session-adapter'

export type HostSessionRestartFields = {
  restartSelection?: RestartSelection
  /** The account a restart retry's send was admitted for; it settles with that send. */
  retryFence?: { messageId: string; cardId?: string; home: AgentSessionAccountHome }
}
