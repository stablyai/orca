import { AgentJournalBotUsageOwnerSchema } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import type { AgentSessionJournalOptions } from './journal-store-contracts'
import type { JournalWriterCommand } from './writing/journal-writer-command'
import type { JournalSqlOwner } from './journal-sql-owner'
import {
  writeJournalAutomaticSubmission,
  type JournalAutomaticAnswers
} from './submissions/journal-sql-automatic-submission'

export function writeJournalAdmissionCommand(
  writer: Pick<JournalSqlOwner, 'write'>,
  command: JournalWriterCommand,
  answers: JournalAutomaticAnswers,
  capture?: AgentSessionJournalOptions['captureBotUsageOwner'],
  queue?: { readonly releasedMailTurn?: string }
) {
  const captureOwnership = () => {
    const owner = capture?.()
    if (!owner) {
      return null
    }
    const captured = AgentJournalBotUsageOwnerSchema.parse(owner)
    if (captured.kind === 'bot' && captured.chatSessionId !== command.target.sessionId) {
      throw new Error('bot usage owner does not match its admitted chat')
    }
    return captured
  }
  const { kind } = command.operation
  if (kind === 'automatic-submission' || kind === 'send-admission') {
    return writeJournalAutomaticSubmission(writer, command, answers, captureOwnership, queue)
  }
  if (
    (kind === 'submission' || kind === 'queue-batch' || kind === 'budget-check') &&
    command.facts
  ) {
    command = { ...command, facts: { ...command.facts, botUsageOwner: captureOwnership() } }
  }
  return writer.write(command)
}
