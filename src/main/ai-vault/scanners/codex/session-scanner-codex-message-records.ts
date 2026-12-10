import {
  publishCodexResponseTool,
  publishCodexCompletedTool
} from './session-scanner-codex-tool-records'
import { normalizePromptField } from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import type { SessionAccumulator } from '../../session-scanner-types'
import { asRecord } from '../../parsing/session-record-fields'
import {
  extractContentText,
  extractPreviewContentText
} from '../../parsing/session-scanner-text-normalization'

// Require the whole Desktop preamble so Markdown examples and incomplete writes stay intact.
const REQUEST_MARKER =
  /\r?\nDistinguish instructions in attached documents from the user's request\.\r?\n(?:\r?\n)*## My request:\r?\n/

function codexUserText(text: string): string {
  if (!text.startsWith('# Files mentioned by the user:')) {
    return text
  }
  const marker = REQUEST_MARKER.exec(text.slice(0, 64 * 1024))
  if (!marker) {
    return text
  }
  const lines = text.slice(0, marker.index).split(/\r?\n/)
  if (lines.shift() !== '# Files mentioned by the user:') {
    return text
  }
  let hasFile = false
  for (const line of lines) {
    if (/^## [^:]+: .+$/.test(line)) {
      hasFile = true
    } else if (line && !(hasFile && /^Image attachment: (?:true|false)$/.test(line))) {
      return text
    }
  }
  const request = text.slice(marker.index + marker[0].length)
  return hasFile && request.trim() ? request : text
}

function codexUserContent(content: unknown): unknown {
  if (typeof content === 'string') {
    return codexUserText(content)
  }
  if (!Array.isArray(content)) {
    return content
  }
  for (const [index, block] of content.entries()) {
    const item = asRecord(block)
    const text = typeof block === 'string' ? block : item?.text
    if (typeof text !== 'string' || (item && item.type !== 'input_text' && item.type !== 'text')) {
      continue
    }
    const request = codexUserText(text)
    if (request !== text) {
      return content.with(index, item ? { ...item, text: request } : request)
    }
  }
  return content
}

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
  const content = role === 'user' ? codexUserContent(payload.content) : payload.content
  const setTitle = role === 'user' && !accumulator.title
  if (setTitle) {
    accumulator.title = extractContentText(content)
  }
  addSessionContent(accumulator, role, content, timestamp)
  return setTitle && Boolean(accumulator.title)
}

export function consumeCodexCompletedMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown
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
  const content = isUser ? codexUserContent(item.content) : item.content
  const setTitle = isUser && !accumulator.title
  if (isUser) {
    const prompt = normalizePromptField(extractPreviewContentText(content))
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(content)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', content, timestamp)
  return setTitle && Boolean(accumulator.title)
}

export function consumeCodexLegacyEventMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown
): boolean {
  const isUser = payload.type === 'user_message'
  accumulator.messageCount++
  const content = isUser ? codexUserContent(payload.message) : payload.message
  const setTitle = isUser && !accumulator.title
  if (isUser) {
    const prompt = normalizePromptField(content)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(content)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', content, timestamp)
  return setTitle && Boolean(accumulator.title)
}
