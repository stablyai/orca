import {
  publishCodexResponseTool,
  publishCodexCompletedTool
} from './session-scanner-codex-tool-records'
import { normalizePromptField } from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import type { SessionAccumulator } from '../../session-scanner-types'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'
import {
  extractContentText,
  extractPreviewContentText
} from '../../parsing/session-scanner-text-normalization'

export function consumeCodexResponseMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown
): boolean {
  publishCodexResponseTool(accumulator, payload, timestamp)
  if (payload.type !== 'message') {
    return false
  }
  accumulator.messageCount++
  const role =
    payload.role === 'assistant' ? 'assistant' : payload.role === 'user' ? 'user' : 'unknown'
  const setTitle = role === 'user' && !accumulator.title
  if (setTitle) {
    accumulator.title = extractContentText(payload.content)
  }
  addSessionContent(accumulator, role, payload.content, timestamp, {
    messageId: extractString(payload.id)
  })
  return setTitle && Boolean(accumulator.title)
}

export function consumeCodexCompletedMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown,
  anchor?: string | null
): boolean {
  publishCodexCompletedTool(accumulator, payload, timestamp)
  const item = asRecord(payload.item)
  if (!item) {
    return false
  }
  const isUser = item.type === 'UserMessage' || item.type === 'user_message'
  const isAssistant = item.type === 'AgentMessage' || item.type === 'agent_message'
  if (!isUser && !isAssistant) {
    return false
  }
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  if (isUser) {
    const prompt = normalizePromptField(extractPreviewContentText(item.content))
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(item.content)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', item.content, timestamp, {
    messageId: anchor ?? extractString(item.id) ?? extractString(payload.id)
  })
  return setTitle && Boolean(accumulator.title)
}

export function consumeCodexLegacyEventMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown
): boolean {
  const isUser = payload.type === 'user_message'
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  if (isUser) {
    const prompt = normalizePromptField(payload.message)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(payload.message)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', payload.message, timestamp, {
    messageId: extractString(payload.id)
  })
  return setTitle && Boolean(accumulator.title)
}
