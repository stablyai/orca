import type { AgentSessionSendResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { JournalSubmissionInput } from './journal-store-contracts'

export type JournalContinuationLaunch = { runtimeFence: number; launchFence: number | undefined }

export type JournalSendAdmission = {
  input: JournalSubmissionInput
  fromPerson: boolean
  fromAgent: boolean
  deliveryMode: 'queue' | 'steer'
  queueOnly?: true
  continuationOfTurnItemId?: string
  /** Orca's memory save is admitted only while this turn (its trigger) is still the chat's newest. */
  memorySaveAfterTurnId?: string
  expectedContinuationLaunch?: JournalContinuationLaunch
}

export type JournalSendAdmissionResult =
  | { kind: 'admitted'; value: AgentSessionSendResult }
  | { kind: 'immediate' }
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'needs-custody'; source: AgentMessageSource }
