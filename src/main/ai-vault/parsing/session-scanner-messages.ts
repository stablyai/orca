import {
  isOrcaDispatchPrompt,
  getAgentRowPrimaryText
} from '#shared/agent-status/presentation/agent-row-primary-text'
import { getOrcaDispatchBriefPointerDispatchId } from '#shared/orchestration/workers/dispatch-brief-pointer'
import { withoutRecentChatsForTitle } from '#shared/agent-session/conversation-naming/recent-chats-title'
import type { AiVaultSessionPreviewMessage } from '#shared/ai-vault/contracts/ai-vault-types'
import { botGroupTurnWords } from '#shared/bots/groups/bot-group-turn-words'
import { timestampIso } from './session-scanner-accumulator'
import {
  extractFullFirstUserPromptText,
  shouldCaptureFullFirstUserPrompt
} from '../prompts/session-scanner-first-user-prompt'
import {
  extractContentText,
  extractPreviewContentText,
  normalizeTitleText,
  normalizePreviewText
} from './session-scanner-text-normalization'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { SessionAccumulator } from '../session-scanner-types'
import { transcriptMessagesFromDecodedMessage } from '../transcripts/session-transcript-message-content'
import {
  decodeSessionMessage,
  type DecodedSessionMessage
} from '../transcripts/session-decoded-message'

export const SESSION_PREVIEW_MESSAGE_LIMIT = 5

type SessionMessageOptions = {
  seedFirstUserPrompt?: boolean
  previewScanLimit?: number
  titleFromPrompt?: boolean
}

export function addSessionContent(
  accumulator: SessionAccumulator,
  role: AiVaultSessionPreviewMessage['role'],
  content: unknown,
  timestamp?: unknown,
  options?: SessionMessageOptions & {
    /** Content for the first prompt and preview; transcript messages keep the stored content. */
    displayContent?: unknown
  }
): boolean {
  const iso = timestampIso(timestamp)
  const message = decodeSessionMessage(role, content, iso, {
    includeTools: accumulator.messages.active
  })
  const displayContent = options?.displayContent
  const display =
    displayContent === undefined || displayContent === content
      ? message
      : decodeSessionMessage(role, displayContent, iso, { includeTools: false })
  return addDecodedSessionMessage(accumulator, message, options, display)
}

export function addSessionText(
  accumulator: SessionAccumulator,
  args: {
    role: AiVaultSessionPreviewMessage['role']
    text: string | null
    timestamp?: unknown
  } & SessionMessageOptions
): void {
  addSessionContent(accumulator, args.role, args.text, args.timestamp, args)
}

/** A bot's chat is sent its other chats' last replies, and a group its history, before the person's
 *  words. Kept here, those words of other chats would make this one answer a search for them. */
function withoutOtherChats(message: DecodedSessionMessage): DecodedSessionMessage {
  const [first, ...rest] = message.blocks
  if (message.role !== 'user' || first?.kind !== 'text') {
    return message
  }
  const text = botGroupTurnWords(withoutRecentChatsForTitle(first.text))
  return text === first.text ? message : { ...message, blocks: [{ ...first, text }, ...rest] }
}

export function addDecodedSessionMessage(
  accumulator: SessionAccumulator,
  stored: DecodedSessionMessage,
  options?: SessionMessageOptions,
  shown: DecodedSessionMessage = stored
): boolean {
  const message = withoutOtherChats(stored)
  const display = shown === stored ? message : withoutOtherChats(shown)
  const textParts = display.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
  const userPrompt = message.role === 'user' && options?.seedFirstUserPrompt !== false
  if (userPrompt && !accumulator.firstUserPrompt && shouldCaptureFullFirstUserPrompt()) {
    accumulator.firstUserPrompt = extractFullFirstUserPromptText(textParts, accumulator.agent)
  }
  if (accumulator.messages.active) {
    for (const transcript of transcriptMessagesFromDecodedMessage(message)) {
      accumulator.messages.push(transcript)
    }
  }
  const previewParts =
    options?.previewScanLimit === undefined
      ? textParts
      : boundedPreviewTextParts(textParts, options.previewScanLimit)
  const text = extractPreviewContentText(previewParts, message.role)
  if (userPrompt && text && !accumulator.sessionOrigin) {
    // A wrapped brief pointer can extend past the preview. Never match a later quoted block.
    const opening = isOrcaDispatchPrompt(text)
      ? (textParts.find(isOrcaDispatchPrompt) ?? text)
      : (textParts[0] ?? text)
    applyOrcaWorkerOpening(accumulator, opening, {
      rawTitle: extractContentText(textParts) ?? normalizeTitleText(opening),
      titleFromPrompt: options?.titleFromPrompt
    })
  }
  return addPreviewMessage(accumulator, {
    role: message.role,
    text,
    timestamp: message.timestamp
  })
}

export function applyOrcaWorkerOpening(
  accumulator: SessionAccumulator,
  opening: string,
  options?: { rawTitle?: string | null; titleFromPrompt?: boolean }
): string | null {
  const task = recordSessionOpening(accumulator, opening)
  if (!task) {
    return null
  }
  const rawTitle = options?.rawTitle ?? normalizeTitleText(opening)
  if (
    accumulator.agent === 'claude' ||
    accumulator.agent === 'codebuddy' ||
    (!accumulator.title && (!accumulator.fallbackTitle || accumulator.fallbackTitle === rawTitle))
  ) {
    accumulator.fallbackTitle = task
  } else if (options?.titleFromPrompt || (rawTitle !== null && accumulator.title === rawTitle)) {
    accumulator.title = task
  }
  return task
}

export function recordSessionOpening(
  accumulator: SessionAccumulator,
  prompt: string
): string | null {
  if (accumulator.sessionOrigin) {
    return null
  }
  if (isOrcaDispatchPrompt(prompt)) {
    accumulator.sessionOrigin = 'orca'
    const dispatchId = getOrcaDispatchBriefPointerDispatchId(prompt)
    return normalizeTitleText(dispatchId ?? getAgentRowPrimaryText({ prompt }))
  }
  accumulator.sessionOrigin = 'main'
  return null
}

function boundedPreviewTextParts(parts: readonly string[], remaining: number): string[] {
  const bounded: string[] = []
  for (const part of parts) {
    if (remaining <= 0) {
      break
    }
    bounded.push(sliceAtCodeUnitLimit(part, remaining))
    remaining -= Math.min(part.length, remaining)
  }
  return bounded
}

export function addPreviewMessage(
  accumulator: SessionAccumulator,
  message: { role: AiVaultSessionPreviewMessage['role']; text: string | null; timestamp?: unknown }
): boolean {
  const text = normalizePreviewText(message.text ?? '', message.role)
  if (!text) {
    return false
  }
  accumulator.previewMessages.push({
    role: message.role,
    text,
    timestamp: timestampIso(message.timestamp)
  })
  if (accumulator.previewMessages.length > SESSION_PREVIEW_MESSAGE_LIMIT) {
    accumulator.previewMessages.shift()
    accumulator.previewMessagesTruncated = true
  }
  return true
}
