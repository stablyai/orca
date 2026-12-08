import type Database from '../../sqlite/sync-database'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  readJournalDomainSubmissionAttempt,
  type JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import { journalDomainLastRetry } from './journal-domain-retry-lineage'
import type { JournalSqlScope } from './journal-sql-scope'
import type { JournalSubmissionInput } from './journal-store-contracts'

/** A Retry names a send rejected for instruction recovery; the new send joins that send's lineage
 *  at its root. Refused when the named send was already retried, changed, or is not such a send. */
export function journalSqlSendRetryRoot(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  scope: JournalSqlScope,
  input: JournalSubmissionInput
): { root?: string } | { refusal: AgentSessionWireRefusal } {
  const requestedRetry = input.retryOfClientMessageId
  if (!requestedRetry) {
    return {}
  }
  const requested = readJournalDomainSubmissionAttempt(db, target, requestedRetry)
  const root = requested?.submission.retryOfClientMessageId ?? requestedRetry
  const original =
    root === requestedRetry ? requested : readJournalDomainSubmissionAttempt(db, target, root)
  const originalBody = original?.admission.body
  if (
    input.origin !== 'client' ||
    requested?.submission.dispatchState !== 'rejected' ||
    !readAgentSessionFailureFact(requested.submission.rejection)?.instructionRecovery ||
    original?.submission.origin !== 'client' ||
    original.submission.dispatchState !== 'rejected' ||
    original.submission.retryOfClientMessageId !== undefined ||
    !readAgentSessionFailureFact(original.submission.rejection)?.instructionRecovery ||
    original.submission.payloadFingerprint !== input.payloadFingerprint ||
    requested.submission.payloadFingerprint !== input.payloadFingerprint ||
    originalBody?.role !== 'user' ||
    originalBody.from ||
    journalDomainLastRetry(scope, root, true)
  ) {
    return {
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'messageIdReused' },
        'This message has already been retried or has changed.'
      )
    }
  }
  return { root }
}

/** The submission as written: a retry records its lineage's root; a picked target's options
 *  replace the send's, and a switch to another agent drops options meant for this one. */
export function journalSqlSubmissionInput(
  input: JournalSubmissionInput,
  provider: AgentSessionRecord['provider'] | undefined,
  retryRoot: string | undefined
): JournalSubmissionInput {
  const retryInput = retryRoot ? { ...input, retryOfClientMessageId: retryRoot } : input
  const targetSel = input.targetSelection
  const switches = targetSel !== undefined && provider !== undefined && targetSel.agent !== provider
  const targetOpts = Object.keys(targetSel?.options ?? {}).length ? targetSel?.options : undefined
  return targetOpts
    ? { ...retryInput, options: targetOpts }
    : switches
      ? { ...retryInput, options: undefined }
      : retryInput
}
