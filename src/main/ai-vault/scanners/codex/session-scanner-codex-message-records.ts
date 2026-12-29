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
import {
  codexUserRequestContent,
  codexUserShellCommand
} from './session-scanner-codex-request-text'

export function consumeCodexResponseMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown,
  initialCwd: string | null
): boolean {
  publishCodexResponseTool(accumulator, payload, timestamp)
  if (payload.type !== 'message') {
    return false
  }
  accumulator.messageCount++
  const role =
    payload.role === 'assistant' ? 'assistant' : payload.role === 'user' ? 'user' : 'unknown'
  const shellCommand = role === 'user' ? codexUserShellCommand(payload.content) : null
  if (shellCommand) {
    // Names the session only until a real prompt does.
    accumulator.fallbackTitle ??= extractContentText(shellCommand)
    addSessionContent(accumulator, role, payload.content, timestamp, {
      displayContent: shellCommand,
      seedFirstUserPrompt: false
    })
    return false
  }
  const setTitle = role === 'user' && !accumulator.title
  const request =
    role === 'user' ? codexUserRequestContent(payload.content, initialCwd) : payload.content
  if (setTitle) {
    accumulator.title = extractContentText(request)
  }
  addSessionContent(accumulator, role, payload.content, timestamp, {
    displayContent: request,
    titleFromPrompt: setTitle
  })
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
  const isUser =
    item.type === 'UserMessage' || item.type === 'user_message' || item.type === 'userMessage'
  const isAssistant =
    item.type === 'AgentMessage' || item.type === 'agent_message' || item.type === 'agentMessage'
  if (!isUser && !isAssistant) {
    return false
  }
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  const content =
    item.type === 'agentMessage' && typeof item.text === 'string' ? item.text : item.content
  const request = isUser ? codexUserRequestContent(content) : content
  if (isUser) {
    const prompt = normalizePromptField(extractPreviewContentText(request))
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(request)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', content, timestamp, {
    displayContent: request,
    titleFromPrompt: setTitle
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
  const request = isUser ? codexUserRequestContent(payload.message) : payload.message
  if (isUser) {
    const prompt = normalizePromptField(request)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(request)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', payload.message, timestamp, {
    displayContent: request,
    titleFromPrompt: setTitle
  })
  return setTitle && Boolean(accumulator.title)
}
