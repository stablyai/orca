import type { AiVaultSessionPreviewMessage } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { timestampIso } from './session-scanner-accumulator'
import {
  extractFullFirstUserPromptText,
  shouldCaptureFullFirstUserPrompt
} from '../prompts/session-scanner-first-user-prompt'
import {
  extractPreviewContentText,
  normalizePreviewText
} from './session-scanner-text-normalization'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { SessionAccumulator } from '../session-scanner-types'
import { transcriptMessagesFromDecodedMessage } from '../transcripts/session-transcript-message-content'
import {
  decodeSessionMessage,
  type DecodedSessionMessage
} from '../transcripts/session-decoded-message'

export const SESSION_PREVIEW_MESSAGE_LIMIT = 5

type SessionMessageOptions = { seedFirstUserPrompt?: boolean; previewScanLimit?: number }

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

export function addDecodedSessionMessage(
  accumulator: SessionAccumulator,
  message: DecodedSessionMessage,
  options?: SessionMessageOptions,
  display: DecodedSessionMessage = message
): boolean {
  const textParts = display.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
  if (
    message.role === 'user' &&
    options?.seedFirstUserPrompt !== false &&
    !accumulator.firstUserPrompt &&
    shouldCaptureFullFirstUserPrompt()
  ) {
    accumulator.firstUserPrompt = extractFullFirstUserPromptText(textParts)
  }
  if (accumulator.messages.pushDisplayMessage) {
    accumulator.messages.pushDisplayMessage(display)
  } else if (accumulator.messages.active) {
    for (const transcript of transcriptMessagesFromDecodedMessage(message)) {
      accumulator.messages.push(transcript)
    }
  }
  const previewParts =
    options?.previewScanLimit === undefined
      ? textParts
      : boundedPreviewTextParts(textParts, options.previewScanLimit)
  return addPreviewMessage(accumulator, {
    role: message.role,
    text: extractPreviewContentText(previewParts, message.role),
    timestamp: message.timestamp
  })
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
