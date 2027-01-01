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
  steerWithRunningTurnOptions?: true
  deliveryMode: 'queue' | 'steer'
  queueOnly?: true
  /** A scripted follow-up waits behind failed-turn holds; a typed recovery can go first. */
  queueBehindFailure?: true
  /** An automation run in a chat whose limit wait the host will end; a closed or sleeping one never is. */
  waitsForLimit?: true
  /** Nobody chose a model for this message: queued, it runs on the chat's model at delivery. */
  followsChatModel?: true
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
