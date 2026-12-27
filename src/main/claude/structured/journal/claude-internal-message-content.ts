import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'
import { readClaudeFrameString } from '../startup/claude-structured-init-proof'
import type { ClaudeSession } from '../claude-structured-session-state'

export { claudeMessageWithoutSyntheticText }

/** The inputs a turn end answers, or `none` while the open command waits unstarted, when what it
 *  gathered so far is another reply's too. */
export type ClaudeTurnAnswers = string[] | 'none'

export function claudeResultUserMessageUuids(message: Record<string, unknown>): string[] {
  const uuids = message.user_message_uuids
  return Array.isArray(uuids)
    ? uuids.filter((member): member is string => typeof member === 'string' && member.length > 0)
    : []
}

/** Snapshot before replay removes waiters, since journal delivery can be deferred. */
export function claudeFrameAnswers(
  frame: Record<string, unknown>,
  session: ClaudeSession
): ClaudeTurnAnswers | undefined {
  const inputs = claudeResultUserMessageUuids(frame)
  const primary = readClaudeFrameString(frame, 'user_message_uuid')
  if (primary && !inputs.includes(primary)) {
    inputs.push(primary)
  }
  const origin = readClaudeFrameString(asRecord(frame.origin) ?? {}, 'kind')
  const answers = inputs.length > 0 || (origin && origin !== 'human') ? inputs : undefined
  const command = session.translator?.turnCycle.command
  const waiter = command && session.dispatchWaiters.find((w) => w.sentUuid === command.sentUuid)
  if (!waiter || inputs.includes(command.sentUuid)) {
    return answers
  }
  if (waiter.commandLifecycle !== undefined) {
    return waiter.commandLifecycle === 'queued' ? 'none' : answers
  }
  // Claude reading a later send means it passed this one over.
  const unreported =
    session.reportsLifecycle === true &&
    waiter.dispatchSequence >= session.latestReadDispatchSequence
  // `queued` follows the send at once, so compaction or a second idle without it means it is not coming.
  const overdue =
    command.compacted || command.failed || (frame.type !== 'result' && command.heldAtIdle)
  return unreported && (answers || !overdue) ? 'none' : answers
}

export function withClaudeConversationContent(
  handle: ClaudeJournalTranslator['handle']
): ClaudeJournalTranslator['handle'] {
  return (event) => {
    if (event.type === 'message') {
      const message = claudeMessageWithoutSyntheticText(event.message)
      if (!message) {
        return
      }
      event = { ...event, message }
    }
    handle(event)
  }
}

export function isClaudeInjectedUserMessage(frame: Record<string, unknown>): boolean {
  return (
    frame.type === 'user' &&
    (frame.isMeta === true ||
      frame.isSynthetic === true ||
      frame.isCompactSummary === true ||
      asRecord(frame.origin)?.kind === 'task-notification')
  )
}

/** A delivered task notification: Claude resuming on its own, a turn no prompt opened. */
export function isClaudeTaskNotificationTurnStart(frame: Record<string, unknown>): boolean {
  return (
    frame.type === 'user' &&
    asRecord(frame.origin)?.kind === 'task-notification' &&
    frame.isMeta !== true &&
    frame.isSynthetic !== true &&
    frame.isCompactSummary !== true
  )
}
