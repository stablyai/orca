import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'
import type { ClaudeSession } from '../claude-structured-session-state'

export { claudeMessageWithoutSyntheticText }

export type ClaudeTurnAnswers = string[] | 'none'

export function claudeResultUserMessageUuids(message: Record<string, unknown>): string[] {
  const uuids = message.user_message_uuids
  return Array.isArray(uuids)
    ? uuids.filter((member): member is string => typeof member === 'string' && member.length > 0)
    : []
}

/** Snapshot before replay removes waiters, since journal delivery can be deferred. */
export function claudeTurnEndAnswers(
  frame: Record<string, unknown>,
  session: ClaudeSession
): ClaudeTurnAnswers | undefined {
  if (frame.type !== 'result') {
    const command = session.translator?.turnCycle.command
    const waiter = command && session.dispatchWaiters.find((w) => w.sentUuid === command.sentUuid)
    return waiter &&
      (waiter.commandLifecycle === 'queued' ||
        (waiter.commandLifecycle === undefined && session.sendCorrelation === 'lifecycle'))
      ? 'none'
      : undefined
  }

  const inputs = claudeResultUserMessageUuids(frame)
  const primary = frame.user_message_uuid
  if (typeof primary === 'string' && primary.length > 0 && !inputs.includes(primary)) {
    inputs.push(primary)
  }
  if (inputs.length > 0) {
    session.sendCorrelation ??= 'named'
    return inputs
  }
  const origin = asRecord(frame.origin)?.kind
  return session.sendCorrelation ||
    (typeof origin === 'string' && origin.length > 0 && origin !== 'human')
    ? 'none'
    : undefined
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
