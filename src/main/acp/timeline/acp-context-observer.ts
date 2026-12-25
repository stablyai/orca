import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

export type AcpContextObserver = {
  readonly healthy: boolean
  readonly windowTokens?: number
  request(total: number, at: number, deliver: (usage?: AgentSessionContextUsage) => void): void
  cancel(): void
}

export type AcpContextObserverFactory = (input: {
  launch: Pick<AcpStructuredLaunch, 'args' | 'env'>
  providerSessionId: string
  now: () => number
}) => AcpContextObserver | null
