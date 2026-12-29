import type { JournalSendAdmissionResult } from '../journal-send-admission'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { copyJournalCurrentWorkAuthority } from '../status/journal-observer-read'
import type {
  JournalAutomaticAdmit,
  JournalAutomaticSelection,
  JournalAutomaticSubmissionResult
} from '../journal-automatic-submission'
import { journalMailSenderKey } from '../writing/journal-writer-host-facts'
import type { JournalWriterCommand } from '../writing/journal-writer-command'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { SqlJournalAppends } from '../store/journal-sql-appends'
import type { QueuedMessageOwed } from '../queued-messages/queued-message-consume-error'
import type { JournalOperationReceipt } from '../writing/journal-row-writer'

/** Host answer for queued switches: `owes` blocks explicit picks; `owesImplicit` also checks open worker tasks. */
export type JournalAutomaticOwedWork = boolean | { owes: boolean; owesImplicit: boolean }

/** The host's answers a claim asks within its lane: each sender's mail custody, and its card guard. */
export type JournalAutomaticAnswers = {
  custody?: (source: AgentMessageSource) => QueuedMessageOwed
  admission?: JournalAutomaticAdmit
  /** Whether the chat owes work, asked only once a card picked for another agent comes next. */
  owedWork?: () => Promise<JournalAutomaticOwedWork>
}

/** The journal lane spans the live capture, finite custody answers and the writer acknowledgement. */
export async function claimJournalAutomaticSubmission(
  journal: Pick<SqlJournalAppends, 'write'>,
  input: { clientMessageId: string; fence: number },
  capture: () => JournalAutomaticSelection | Promise<JournalAutomaticSelection>,
  owed: (source: AgentMessageSource) => QueuedMessageOwed,
  receipt?: JournalOperationReceipt,
  admit?: JournalAutomaticAdmit,
  owedWork?: () => Promise<JournalAutomaticOwedWork>
): Promise<JournalAutomaticSubmissionResult> {
  const commit = await journal.write(
    { kind: 'automatic-submission', ...input },
    async (context) => {
      const captured = await capture()
      const selection = {
        ...structuredClone(captured),
        authority: copyJournalCurrentWorkAuthority(captured.authority)
      }
      return {
        custody: owed,
        ...(admit ? { admission: admit } : {}),
        ...(owedWork ? { owedWork } : {}),
        facts: {
          automatic: {
            selectionNow: context.savedAt,
            selection,
            ...(admit ? { admitted: null } : {})
          }
        },
        ...(receipt ? { receipt } : {})
      }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automatic-submission returns its named claim outcome.
  return commit.value as JournalAutomaticSubmissionResult
}

/** Unanswered mail and an unguarded card yield without effects; the next command keeps the same
 *  lane, live capture and the answers so far, so the guard binds to the card the writer claims. */
export async function writeJournalAutomaticSubmission(
  writer: Pick<JournalSqlOwner, 'write'>,
  command: JournalWriterCommand,
  { custody: owed, admission: admit, owedWork }: JournalAutomaticAnswers,
  queue?: { readonly releasedMailTurn?: string }
) {
  for (;;) {
    // A custody or admission round trip may outlive the setting or account that released mail.
    if (queue && command.facts) {
      command.facts.releasedMailTurn = queue.releasedMailTurn
    }
    const commit = await writer.write(command)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automatic-submission returns its named outcome.
    const result = commit.value as JournalAutomaticSubmissionResult | JournalSendAdmissionResult
    const automatic = command.facts?.automatic
    if (result.kind === 'needs-admission' && automatic && admit?.(result)) {
      const { messageId, fingerprint } = result
      command = {
        ...command,
        facts: {
          ...command.facts!,
          automatic: { ...automatic, admitted: { messageId, fingerprint } }
        }
      }
      continue
    }
    if (result.kind === 'needs-owed-work' && automatic?.selection.picks) {
      const answer = (await owedWork?.()) ?? false
      const owes = typeof answer === 'boolean' ? answer : answer.owes
      const owesImplicit = typeof answer === 'boolean' ? answer : answer.owesImplicit
      command = {
        ...command,
        facts: {
          ...command.facts!,
          automatic: {
            ...automatic,
            selection: {
              ...automatic.selection,
              picks: { ...automatic.selection.picks, owes, owesImplicit }
            }
          }
        }
      }
      continue
    }
    if (result.kind !== 'needs-custody') {
      return commit
    }
    command = {
      ...command,
      facts: {
        ...command.facts!,
        mail: [
          ...(command.facts?.mail ?? []),
          [journalMailSenderKey(result.source), owed?.(result.source) ?? 'unavailable']
        ]
      }
    }
  }
}
