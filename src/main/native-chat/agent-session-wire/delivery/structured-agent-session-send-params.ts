import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { JournalContinuationLaunch } from '../../agent-session-journal/journal-send-admission'
export type StructuredSendAdmissionParams = {
  envelope: { clientOperationId: string; expectedRuntimeFence?: number | null }
  body: AgentJournalMessageItem
  steerIntoTurnItemId?: string
  delivery?: 'queue-if-active'
  queuedImageCards?: boolean
  options?: Readonly<Record<string, string>>
  selection?: Readonly<Record<string, string>>
  optionsAgent?: StructuredAgentId
  targetSelection?: StructuredAgentSessionTargetSelection
  userSend?: true
  personsMessage?: true
  continuation?: true
  usageLimitContinuationOfTurnItemId?: string
  failedTurnContinuationOfTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
  expectedContinuationLaunch?: JournalContinuationLaunch
  expectedEpoch?: string
  /** Asked inside the admission write, right before it commits; a throw refuses the send as itself. */
  admitting?: () => void
} & Pick<StructuredAgentSessionCaller, 'readsAgent'>

export type StructuredSendHostParams = Pick<
  StructuredSendAdmissionParams,
  | 'steerIntoTurnItemId'
  | 'expectedContinuationLaunch'
  | 'expectedEpoch'
  | 'admitting'
  | 'failedTurnContinuationOfTurnItemId'
>
