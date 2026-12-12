import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AcpContextUsageResolver } from '../launch/acp-launch-contract'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

export type AcpStructuredLaneDeps = {
  sink: ProviderTimelineSink
  sessionId: string
  agent: string
  agentName: string
  generation: string
  /** A relayed agent's requests are its process's: a reattach keeps their cards. */
  requestGeneration?: string
  providerSessionId: string
  dialect: AcpDialect
  contextUsageResolver?: AcpContextUsageResolver
  logger: StructuredAgentSessionLogger
  /** First provider event confirms receipt of an Orca send. */
  onInputAccepted: (clientMessageId: string) => void
  /** Permanent sink refusal prevents further journaling. */
  onFailed: (reason: string) => void
  onChildWorkEvidence?: (evidence: AgentChildWorkEvidence[]) => void
  onChildWorkFailure?: (error: unknown) => void
  now?: () => number
  childStops?: () => AcpChildStops
  /** An agent-started turn ended (quiet, Stop or a send): its messages stream no more. */
  onAgentTurnEnded?: () => void
}
