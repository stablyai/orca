import type { AgentSessionSendResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import {
  refuse,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { JournalSubmissionInput } from './journal-store-contracts'
import { sameJournalCursor } from './replay/journal-cursor'

export type JournalContinuationLaunch = { runtimeFence: number; launchFence: number | undefined }

export type JournalSendAdmission = {
  input: JournalSubmissionInput
  fromPerson: boolean
  fromAgent: boolean
  steerIntoTurnItemId?: string
  steerWithRunningTurnOptions?: true
  deliveryMode: 'queue' | 'steer'
  queueOnly?: true
  /** A scripted follow-up, or one written before the turn failed, waits behind failed-turn holds; a
   *  typed recovery can go first. */
  queueBehindFailure?: true
  /** Nobody chose a model for this message: queued, it runs on the chat's model at delivery. */
  followsChatModel?: true
  continuationOfTurnItemId?: string
  continuationMode?: 'usage-limit' | 'failed-turn'
  expectedContinuationLaunch?: JournalContinuationLaunch
  /** Refuses fresh admission if the conversation's public epoch changed before this write ran. */
  expectedEpoch?: string
  /** Refuses fresh admission if the send would queue, switch providers, or see the public cursor move past this position. */
  immediateAtCursor?: AgentJournalCursor
}

export type JournalSendAdmissionResult =
  | { kind: 'admitted'; value: AgentSessionSendResult }
  | { kind: 'immediate' }
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'needs-custody'; source: AgentMessageSource }

export const sendAdmissionSupersededRefusal = (): AgentSessionWireRefusal =>
  refuse(
    'agent_session_operation_invalid',
    { reason: 'continuationSuperseded' },
    'This chat has moved on. Check the latest messages before continuing.'
  )

export const sendAdmissionReplacedEpochRefusal = (): AgentSessionWireRefusal =>
  refuse(
    'agent_session_operation_invalid',
    { reason: 'continuationSuperseded' },
    'This chat’s conversation was replaced before the send was admitted.'
  )

export const sendAdmissionImmediateCursorMoved = (
  expected: AgentJournalCursor | undefined,
  unavailable: boolean,
  actual: () => AgentJournalCursor
): boolean => expected !== undefined && (unavailable || !sameJournalCursor(actual(), expected))
