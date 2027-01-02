import { hash } from 'node:crypto'
import type { CodexSessionParseState } from './session-scanner-codex-parser'
import {
  publishCodexResponseTool,
  publishCodexCompletedTool
} from './session-scanner-codex-tool-records'
import { normalizePromptField } from '#shared/agent-status/contracts/agent-status-field-normalization'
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

function imageLabels(imageCount: number): string {
  return Array.from({ length: imageCount }, (_, i) => `[Image #${i + 1}]`).join(' ')
}

function responseText(content: unknown) {
  if (typeof content === 'string') {
    return { text: content, imageCount: 0 }
  }
  if (!Array.isArray(content)) {
    return null
  }
  const parts: string[] = []
  let imageCount = 0
  for (let i = 0; i < content.length; i++) {
    const block = asRecord(content[i])
    if (typeof content[i] === 'string') {
      parts.push(content[i])
    } else if (block?.type === 'input_image') {
      imageCount++
    } else if (
      block?.type === 'input_text' &&
      (block.text === '<image>' || block.text === `<image name=[Image #${imageCount + 1}]>`) &&
      asRecord(content[i + 1])?.type === 'input_image' &&
      asRecord(content[i + 2])?.type === 'input_text' &&
      asRecord(content[i + 2])?.text === '</image>'
    ) {
      imageCount++
      i += 2
    } else if (
      (block?.type === 'input_text' || block?.type === 'output_text' || block?.type === 'text') &&
      typeof block.text === 'string'
    ) {
      parts.push(block.text)
    } else {
      return null
    }
  }
  const text = parts.join('\n')
  return { text: imageCount > 0 && !text.trim() ? imageLabels(imageCount) : text, imageCount }
}

// Publish the first complete line immediately. Only its opposite-source copy can consume this key.
function isLegacyCopy(
  state: CodexSessionParseState,
  source: 'response_item' | 'event_msg',
  role: 'user' | 'assistant',
  text: string,
  imageCount: number
): boolean {
  const key = `${role}:${imageCount}:${hash('sha256', text)}`
  const matched = state.expectedLegacyCopy === `${source}:${key}`
  const other = source === 'response_item' ? 'event_msg' : 'response_item'
  state.expectedLegacyCopy = matched ? undefined : `${other}:${key}`
  return matched
}

export function consumeCodexResponseMessage(
  state: CodexSessionParseState,
  payload: Record<string, unknown>,
  timestamp: unknown
): boolean {
  const { accumulator } = state
  publishCodexResponseTool(accumulator, payload, timestamp)
  if (payload.type !== 'message') {
    return false
  }
  const role =
    payload.role === 'assistant' ? 'assistant' : payload.role === 'user' ? 'user' : 'unknown'
  const message = role === 'unknown' ? null : responseText(payload.content)
  if (role === 'unknown' || !message) {
    state.expectedLegacyCopy = undefined
  } else if (isLegacyCopy(state, 'response_item', role, message.text, message.imageCount)) {
    return false
  }
  accumulator.messageCount++
  const content = role === 'user' && message?.imageCount ? message.text : payload.content
  const shellCommand = role === 'user' ? codexUserShellCommand(content) : null
  if (shellCommand) {
    // Names the session only until a real prompt does.
    accumulator.fallbackTitle ??= extractContentText(shellCommand)
    addSessionContent(accumulator, role, content, timestamp, {
      displayContent: shellCommand,
      seedFirstUserPrompt: false
    })
    return false
  }
  const setTitle = role === 'user' && !accumulator.title
  const initialCwd = state.inInitialContext ? accumulator.cwd : null
  const request = role === 'user' ? codexUserRequestContent(content, initialCwd) : content
  if (setTitle) {
    accumulator.title = extractContentText(request)
  }
  addSessionContent(accumulator, role, content, timestamp, {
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
  const isUser = item.type === 'UserMessage' || item.type === 'user_message'
  const isAssistant = item.type === 'AgentMessage' || item.type === 'agent_message'
  if (!isUser && !isAssistant) {
    return false
  }
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  const request = isUser ? codexUserRequestContent(item.content) : item.content
  if (isUser) {
    const prompt = normalizePromptField(extractPreviewContentText(request))
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(request)
    }
  }
  addSessionContent(accumulator, isUser ? 'user' : 'assistant', item.content, timestamp, {
    displayContent: request,
    titleFromPrompt: setTitle
  })
  return setTitle && Boolean(accumulator.title)
}

export function consumeCodexLegacyEventMessage(
  state: CodexSessionParseState,
  payload: Record<string, unknown>,
  timestamp: unknown
): boolean {
  const { accumulator } = state
  const isUser = payload.type === 'user_message'
  const role = isUser ? 'user' : 'assistant'
  const imageCount =
    isUser && state.historyMode !== 'paginated'
      ? (Array.isArray(payload.local_images) ? payload.local_images.length : 0) +
        (Array.isArray(payload.images) ? payload.images.length : 0)
      : 0
  const content =
    imageCount > 0 &&
    (!payload.message || (typeof payload.message === 'string' && !payload.message.trim()))
      ? imageLabels(imageCount)
      : payload.message
  const request = isUser ? codexUserRequestContent(content) : content
  if (isUser) {
    const prompt = normalizePromptField(request)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
  }
  if (typeof content !== 'string') {
    state.expectedLegacyCopy = undefined
  } else if (
    state.historyMode !== 'paginated' &&
    isLegacyCopy(state, 'event_msg', role, content, imageCount)
  ) {
    return false
  }
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  if (setTitle) {
    accumulator.title = extractContentText(request)
  }
  addSessionContent(accumulator, role, content, timestamp, {
    displayContent: request,
    titleFromPrompt: setTitle
  })
  return setTitle && Boolean(accumulator.title)
}
