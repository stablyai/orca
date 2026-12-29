import {
  publishCodexResponseTool,
  publishCodexCompletedTool
} from './session-scanner-codex-tool-records'
import { normalizePromptField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import { timestampIso } from '../../parsing/session-scanner-accumulator'
import { addSessionContent } from '../../parsing/session-scanner-messages'
import type { SessionAccumulator } from '../../session-scanner-types'
import { transcriptMessagesFromContent } from '../../transcripts/session-transcript-message-content'
import { asRecord } from '../../parsing/session-record-fields'
import {
  extractContentText,
  extractPreviewContentText
} from '../../parsing/session-scanner-text-normalization'
import {
  codexUserRequestContent,
  codexUserShellCommand
} from './session-scanner-codex-request-text'

export function consumeLegacyImageResponse(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown
) {
  const { content } = payload
  if (payload.type !== 'message' || payload.role !== 'user' || !Array.isArray(content)) {
    return
  }
  const imageCount = (content.length - 1) / 3
  if (imageCount < 1 || !Number.isInteger(imageCount)) {
    return
  }
  const prompt = asRecord(content.at(-1))
  if (prompt?.type !== 'input_text' || typeof prompt.text !== 'string') {
    return
  }
  // Keep the standalone response's text without retaining inline image data.
  const text = []
  for (let i = 0; i < imageCount; i++) {
    const open = asRecord(content[3 * i])
    const close = asRecord(content[3 * i + 2])
    if (
      open?.type !== 'input_text' ||
      open.text !== `<image name=[Image #${i + 1}]>` ||
      asRecord(content[3 * i + 1])?.type !== 'input_image' ||
      close?.type !== 'input_text' ||
      close.text !== '</image>'
    ) {
      return
    }
    text.push(open, close)
  }
  text.push(prompt)
  const displayText =
    prompt.text || Array.from({ length: imageCount }, (_, i) => `[Image #${i + 1}]`).join(' ')
  // Publish at the response's byte boundary, while the reader still mutes partial lines.
  if (accumulator.messages.active) {
    for (const message of transcriptMessagesFromContent(
      'user',
      displayText,
      timestampIso(timestamp)
    )) {
      accumulator.messages.push(message)
    }
  }
  return {
    message: prompt.text,
    displayText,
    imageCount,
    timestamp,
    payload: { ...payload, content: text }
  }
}

export function consumeCodexResponseMessage(
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown,
  initialCwd: string | null,
  mode: 'full' | 'previewOnly' = 'full'
): boolean {
  publishCodexResponseTool(accumulator, payload, timestamp)
  if (payload.type !== 'message') {
    return false
  }
  accumulator.messageCount++
  const role =
    payload.role === 'assistant' ? 'assistant' : payload.role === 'user' ? 'user' : 'unknown'
  const transcriptContent = mode === 'previewOnly' ? null : payload.content
  const shellCommand = role === 'user' ? codexUserShellCommand(payload.content) : null
  if (shellCommand) {
    // Names the session only until a real prompt does.
    accumulator.fallbackTitle ??= extractContentText(shellCommand)
    addSessionContent(accumulator, role, transcriptContent, timestamp, {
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
  addSessionContent(accumulator, role, transcriptContent, timestamp, {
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
  accumulator: SessionAccumulator,
  payload: Record<string, unknown>,
  timestamp: unknown,
  matchedImageText: string | null
): boolean {
  const isUser = payload.type === 'user_message'
  accumulator.messageCount++
  const setTitle = isUser && !accumulator.title
  const request = isUser
    ? codexUserRequestContent(matchedImageText ?? payload.message)
    : payload.message
  if (isUser) {
    const prompt = normalizePromptField(request)
    if (prompt) {
      accumulator.lastUserPrompt = prompt
    }
    if (setTitle) {
      accumulator.title = extractContentText(request)
    }
  }
  addSessionContent(
    accumulator,
    isUser ? 'user' : 'assistant',
    matchedImageText !== null ? null : payload.message,
    timestamp,
    {
      displayContent: request,
      titleFromPrompt: setTitle
    }
  )
  return setTitle && Boolean(accumulator.title)
}
