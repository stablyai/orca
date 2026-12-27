import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'

export { claudeMessageWithoutSyntheticText }

export type ClaudeUserFrameOrigin = 'send' | 'human' | 'delivery' | 'injected' | 'unattributed'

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

export function claudeUserFrameOrigin(
  frame: Record<string, unknown>,
  matchesOrcaSend = false
): ClaudeUserFrameOrigin | null {
  if (frame.type !== 'user') {
    return null
  }
  if (matchesOrcaSend) {
    return 'send'
  }
  if (frame.isCompactSummary === true) {
    return 'injected'
  }
  const delivery =
    frame.isSidechain === true || typeof frame.parent_tool_use_id === 'string'
      ? 'injected'
      : 'delivery'
  const originKind = extractString(asRecord(frame.origin)?.kind)
  if (originKind !== null) {
    return originKind === 'human' ? 'human' : delivery
  }
  const turnOrigin = extractString(frame.turnOrigin)
  if (turnOrigin !== null) {
    return turnOrigin === 'human' || turnOrigin === 'sdk' ? 'human' : delivery
  }
  return frame.isMeta === true || frame.isSynthetic === true ? 'injected' : 'unattributed'
}

export function isClaudeInjectedUserMessage(
  frame: Record<string, unknown>,
  matchesOrcaSend = false
): boolean {
  const origin = claudeUserFrameOrigin(frame, matchesOrcaSend)
  return origin === 'delivery' || origin === 'injected'
}

/** A provider-delivered root user turn: Claude resuming on its own, a turn no prompt opened. */
export function isClaudeProviderTurnStart(
  frame: Record<string, unknown>,
  matchesOrcaSend = false
): boolean {
  return claudeUserFrameOrigin(frame, matchesOrcaSend) === 'delivery'
}

/** A delivered task notification: Claude resuming on its own, a turn no prompt opened. */
export function isClaudeTaskNotificationTurnStart(frame: Record<string, unknown>): boolean {
  return (
    claudeUserFrameOrigin(frame) === 'delivery' &&
    asRecord(frame.origin)?.kind === 'task-notification' &&
    frame.isMeta !== true &&
    frame.isSynthetic !== true
  )
}
