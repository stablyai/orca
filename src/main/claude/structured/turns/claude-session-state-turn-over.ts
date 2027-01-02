// Idle ends turns even when results are missing; requires_action stays open for pending user input.

import { claudeText } from '../journal/claude-structured-item-translation'
import { isRootClaudeFrame } from './claude-turn-opening'
import type { ClaudeJournalTranslator } from '../journal/claude-journal-translator-contract'

function isClaudeSessionStateFrame(message: Record<string, unknown>): boolean {
  return message.type === 'system' && message.subtype === 'session_state_changed'
}

export function claudeSessionStateEndsTurn(message: Record<string, unknown>): boolean {
  return isClaudeSessionStateFrame(message) && claudeText(message.state) === 'idle'
}

/** Whether this frame leaves Claude between cycles; undefined when it doesn't say. CLIs that report
 *  no session state still end each cycle with a result and begin it with an init. */
export function claudeBetweenCycles(message: Record<string, unknown>): boolean | undefined {
  if (isClaudeSessionStateFrame(message)) {
    return claudeSessionStateEndsTurn(message)
  }
  if (!isRootClaudeFrame(message)) {
    return undefined
  }
  if (message.type === 'result') {
    return true
  }
  return message.type === 'system' && message.subtype === 'init' ? false : undefined
}

export function idleClaudeJournalTurn(
  translator: ClaudeJournalTranslator,
  sessionId: string,
  providerSessionId: string,
  observedAt?: number
): void {
  translator.handle({
    type: 'message',
    sessionId,
    message: {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      session_id: providerSessionId
    },
    ...(observedAt === undefined ? {} : { observedAt })
  })
}
