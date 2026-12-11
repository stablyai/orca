import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A message composed before the chat moved to another agent, without picking it, keeps none of
 *  the outgoing agent's options. */
export function submissionOptionsOnProvider(
  submission: Pick<AgentJournalSubmission, 'fence' | 'options' | 'targetSelection'>,
  record: Pick<AgentSessionRecord, 'provider' | 'providerSwitchedAtFence'> | null | undefined
): AgentJournalSubmission['options'] {
  const switchedSince =
    record?.providerSwitchedAtFence !== undefined &&
    submission.fence < record.providerSwitchedAtFence
  return switchedSince && submission.targetSelection?.agent !== record.provider
    ? undefined
    : submission.options
}
