import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAccountHome as AccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type * as Provider from '../providers/structured-agent-session-adapter'

/** In-memory restart selection, retry account fence, and live restart-resume progress for a chat. */
export type HostSessionRestartState = {
  restartSelection?: Provider.RestartSelection
  /** The account a restart retry's send was admitted for; it settles with that send. */
  retryFence?: { messageId: string; cardId?: string; home: AccountHome }
  /** One live restart action owns progress. */
  restartResume?: NonNullable<AgentSessionStatusSummary['restartResume']> & { operationId: string }
}
