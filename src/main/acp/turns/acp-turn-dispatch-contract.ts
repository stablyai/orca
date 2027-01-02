import type { SubmissionRejectionFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalDispatchRejection } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpSessionSteering } from '../acp-dialects/acp-steering-dialect'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type {
  AgentJournalAnsweredTurnIdentity,
  AgentJournalNotAnswered
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ContentBlock, SessionConfigOption } from '../generated/acp-protocol.generated'

export type AcpDispatchSettlement = { clientMessageId: string } & (
  | {
      providerIdentity: AgentJournalItemIdentity
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
      notAnswered?: AgentJournalNotAnswered
    }
  | ({ state: 'rejected' } & AgentJournalDispatchRejection)
  | { state: 'unknown'; reason: string }
)

// `adopted`: an earlier app's prompt, whose acceptance no replay settles.
export type AcpTurnSend = {
  liveTurnId?: string
  automaticRelease?: true
  unwatched?: true
  clientMessageId: string
  prompt: ContentBlock[]
  requestedAt: number
  adopted?: true
  /** The applied OMP selection, as sent and as resolved by the agent. */
  promptSelection?: () => AcpTurnSend['answeringFor']
  answeringFor?: { input: string; original: string }
  commandSelection?: (
    options: SessionConfigOption[]
  ) => StructuredAgentSessionOptionsReportedEvent['commandSelection']
  steerCommand?: () => ReturnType<AcpStructuredConnection['prompt']> | undefined
  /** Synchronous pre-release guard for queued steers whose preconditions can drift while waiting. */
  rejectBeforeStart?: () => SubmissionRejectionFact | null
}
/** `wait` holds the send for the next prompt without cancelling the running one. */
export type AcpSteerMode = 'mail' | 'steer' | 'cancel' | 'wait'

export type AcpStructuredTurnsDeps = {
  connection: Pick<
    AcpStructuredConnection,
    'prompt' | 'cancel' | 'requestExtension' | 'steerSession'
  >
  steering?: { sessionId: string; protocol: AcpSessionSteering }
  /** The agent has yet to say whether it steers; a steer waits for the answer instead of cancelling. */
  steeringUnconfirmed?: boolean
  withdrawRequests: () => void
  /** A card waits for the person's answer. */
  requestsOpen?: () => boolean
  /** An earlier app started this agent, so this one missed some of what it did. */
  agentKept?: boolean
  /** Withdraw requests the agent abandoned when this prompt answered. */
  withdrawPromptRequests: (clientMessageId: string) => void
  lane: AcpStructuredLane
  agentName: string
  dialect?: AcpDialect
  compactCommand?: string
  /** Compacts outside the prompt when the agent's ACP cannot; an abort stops it. */
  compactSession?: (signal: AbortSignal) => Promise<void>
  now: () => number
  /** The last prompt ended and nothing waits behind it. */
  onPromptsDone?: () => void
  settle: (settlement: AcpDispatchSettlement) => void
  /** Replace the child so the next send reopens the session. */
  sessionLost: (error: Error) => void
  keepSessionAfterLoss?: (error: Error) => boolean
  cancelGraceMs?: number
  onCancelTimeout?: (reason: string) => void
  /** Called once after a model reply step settles into background-wait so queued follow-ups can drain. */
  onQueueBoundary?: () => void
  /** True while an interactive permission/question request is open or awaiting async approval checks. */
  hasPendingRequests?: () => boolean
  /** Notifies turns when all pending interactive requests have settled. */
  bindPendingRequestsSettled?: (listener: () => void) => void
  /** The agent had no model for the prompt, which it may word like a sign-in failure. */
  modelRefusal?: (error: AcpAgentError) => SubmissionRejectionFact | undefined
}
