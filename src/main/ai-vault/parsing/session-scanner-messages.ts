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
  options?: SessionMessageOptions
): boolean {
  return addDecodedSessionMessage(
    accumulator,
    decodeSessionMessage(role, content, timestampIso(timestamp), {
      includeTools: accumulator.messages.active
    }),
    options
  )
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
  options?: SessionMessageOptions
): boolean {
  const textParts = message.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
  if (
    message.role === 'user' &&
    options?.seedFirstUserPrompt !== false &&
    !accumulator.firstUserPrompt &&
    shouldCaptureFullFirstUserPrompt()
  ) {
    accumulator.firstUserPrompt = extractFullFirstUserPromptText(textParts)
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
  return pushNormalizedPreviewMessage(
    accumulator,
    message.role,
    extractPreviewContentText(previewParts, message.role),
    message.timestamp
  )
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

function pushNormalizedPreviewMessage(
  accumulator: SessionAccumulator,
  role: AiVaultSessionPreviewMessage['role'],
  text: string | null,
  timestamp?: unknown
): boolean {
  if (!text) {
    return false
  }
  accumulator.previewMessages.push({
    role,
    text,
    timestamp: timestampIso(timestamp)
  })
  if (accumulator.previewMessages.length > SESSION_PREVIEW_MESSAGE_LIMIT) {
    accumulator.previewMessages.shift()
    accumulator.previewMessagesTruncated = true
  }
  return true
}

export function addPreviewMessage(
  accumulator: SessionAccumulator,
  message: { role: AiVaultSessionPreviewMessage['role']; text: string | null; timestamp?: unknown }
): boolean {
  return pushNormalizedPreviewMessage(
    accumulator,
    message.role,
    normalizePreviewText(message.text ?? '', message.role),
    message.timestamp
  )
}
