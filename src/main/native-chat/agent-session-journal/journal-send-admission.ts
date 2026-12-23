import { pendingPromptsAllUnanswerableHere } from '../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { journalDomainInputEligibility } from './journal-domain-input-eligibility'
import type { AgentSessionSendResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { JournalSubmissionInput } from './journal-store-contracts'

export type JournalContinuationLaunch = { runtimeFence: number; launchFence: number | undefined }

export type JournalSendAdmission = {
  input: JournalSubmissionInput
  fromPerson: boolean
  fromAgent: boolean
  steerIntoTurnItemId?: string
  /** Submit straight into this running turn, or refuse; never queue a card. */
  liveTurnId?: string
  deliveryMode: 'queue' | 'steer'
  queueOnly?: true
  continuationOfTurnItemId?: string
  continuationMode?: 'usage-limit' | 'failed-turn'
  expectedContinuationLaunch?: JournalContinuationLaunch
  /** Refuses fresh admission if the conversation's public epoch changed before this write ran. */
  expectedEpoch?: string
}

export type JournalSendAdmissionResult =
  | { kind: 'admitted'; value: AgentSessionSendResult }
  | { kind: 'immediate' }
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'needs-custody'; source: AgentMessageSource }

type Eligibility = ReturnType<typeof journalDomainInputEligibility>

/** A live-turn send never queues: it joins that turn or is refused. */
export function mayQueueBehindWork(
  operation: JournalSendAdmission,
  prompts: Eligibility['prompts']
): boolean {
  return (
    operation.liveTurnId === undefined &&
    (operation.fromAgent || !pendingPromptsAllUnanswerableHere(prompts))
  )
}

export function eligibilityRefusal(
  { liveTurnId }: JournalSendAdmission,
  { blocked, work, prompts }: Eligibility
) {
  if (blocked) {
    return refuse(
      'agent_session_operation_unknown',
      { reason: 'rewindUnconfirmed', rewindReason: 'outcome-unknown' },
      'agent_session_rewind:outcome-unknown'
    )
  }
  return liveTurnId !== undefined &&
    (work.activeTurn()?.turnId !== liveTurnId || prompts.length > 0)
    ? refuse(
        'agent_session_operation_invalid',
        { reason: 'continuationSuperseded' },
        'The turn being steered ended or paused for a person before the message could join it.'
      )
    : null
}
