import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import { isClaudeToolResultContent } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'

export { claudeMessageWithoutSyntheticText }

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

/** A delivered cross-session peer message (SendMessage): Claude saves it with isMeta and origin.kind "peer" (#78746). */
export function isClaudePeerMessageTurnStart(frame: Record<string, unknown>): boolean {
  const content = asRecord(frame.message)?.content
  return (
    frame.type === 'user' &&
    frame.isMeta === true &&
    asRecord(frame.origin)?.kind === 'peer' &&
    frame.isSynthetic !== true &&
    frame.isCompactSummary !== true &&
    !(Array.isArray(content) && content.some(isClaudeToolResultContent))
  )
}
