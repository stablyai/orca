import { createHash } from 'node:crypto'
import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  NativeChatBlock,
  NativeChatRole,
  NativeChatTextBlock
} from '../../../../shared/native-chat/native-chat-types'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../../../shared/agent-session/journal/agent-session-reply-boundary'
import { boundSubagentEntryId } from '../../subagent-entry-id-bounds'
import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody
} from '../../../../shared/agent-session/journal/agent-session-journal-types'

const MAX_LEGACY_IMPORT_SUBAGENTS = 64

export type JournalPayloadLimits = {
  inlineHeadBytes: number
}

// Running revisions retain previews; completed content remains whole.
export const JOURNAL_RUNNING_PREVIEW_LIMITS: JournalPayloadLimits = {
  inlineHeadBytes: 16 * 1024
}

// Unmodeled provider traffic keeps bounded disclosure, not canonical conversation content.
export const PROVIDER_FRAME_PAYLOAD_LIMITS: JournalPayloadLimits = { inlineHeadBytes: 16 * 1024 }

// Approve once replays a denial's whole review. A row holds its frame at most 3x over (text plus escaped
// frame), so 512 KiB keeps it inside the desktop history per-row budget (~1.9 MiB).
export const CODEX_AUTO_REVIEW_DENIAL_FRAME_LIMITS: JournalPayloadLimits = {
  inlineHeadBytes: 512 * 1024
}

// Provider errors are untrusted bulk attached to every submission listing (#20654).
export const JOURNAL_DISPATCH_REASON_LIMITS: JournalPayloadLimits = { inlineHeadBytes: 16 * 1024 }

/** Inline markers prevent plain-string blocks from presenting clipped content as complete. */
export function journalTruncationMarker(byteLength: number, digest: string): string {
  return `\n[Orca: output truncated — ${byteLength} bytes total, digest ${digest.slice(0, 12)}]`
}

export function digestPayload(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

export function journalPayload(payload: string): AgentJournalBoundedPayload {
  return {
    head: payload,
    byteLength: Buffer.byteLength(payload, 'utf8'),
    digest: digestPayload(payload),
    truncated: false
  }
}

export function agentSessionReplyBoundaryBody(): Required<
  Pick<NativeChatTextBlock, 'text' | 'providerFrame'>
> {
  return {
    text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
    providerFrame: { ...AGENT_SESSION_REPLY_BOUNDARY_FRAME, payload: journalPayload('') }
  }
}

export function journalToolPayload(payload: string, running: boolean): AgentJournalBoundedPayload {
  return running ? boundPayload(payload, JOURNAL_RUNNING_PREVIEW_LIMITS) : journalPayload(payload)
}

/** Growing calls are re-saved on every revision, so the journal keeps whole output only on the closing one. */
export function boundRunningToolOutput(body: AgentJournalItemBody): AgentJournalItemBody {
  if (body.kind !== 'tool-call' || body.state !== 'running' || !body.output) {
    return body
  }
  const { output } = body
  const limit = JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes
  return output.truncated || output.byteLength <= limit
    ? body
    : { ...body, output: { ...output, head: utf8Head(output.head, limit), truncated: true } }
}

/** Digest/byteLength describe the original, even when only its head is retained. */
export function boundPayload(
  payload: string,
  limits: JournalPayloadLimits
): AgentJournalBoundedPayload {
  const byteLength = Buffer.byteLength(payload, 'utf8')
  const digest = digestPayload(payload)
  if (byteLength <= limits.inlineHeadBytes) {
    return { head: payload, byteLength, digest, truncated: false }
  }
  return { head: utf8Head(payload, limits.inlineHeadBytes), byteLength, digest, truncated: true }
}

/** Encode only the bounded head without splitting UTF-8 characters. */
export function utf8Head(text: string, maxBytes: number): string {
  const boundedBuffer =
    Number.isSafeInteger(maxBytes) && maxBytes >= 0 ? Buffer.allocUnsafe(maxBytes) : null
  return boundedBuffer
    ? boundedBuffer.toString('utf8', 0, boundedBuffer.write(text, 0, boundedBuffer.length, 'utf8'))
    : clipUtf8(Buffer.from(text, 'utf8'), maxBytes)
}

export function boundInlineText(
  payload: string,
  limits: JournalPayloadLimits
): { text: string; bounded: AgentJournalBoundedPayload } {
  const bounded = boundPayload(payload, limits)
  if (!bounded.truncated) {
    return { text: payload, bounded }
  }
  return {
    text: bounded.head + journalTruncationMarker(bounded.byteLength, bounded.digest),
    bounded
  }
}

const UNSERIALIZABLE_INPUT = '[unserializable input]'

// A preview can end inside a JSON token, including before its first byte at a zero budget.
function canStartToolInput(head: string, byteLength: number): boolean {
  return (
    head === '' ||
    /^["[{0-9-]/.test(head) ||
    ['null', 'true', 'false'].some(
      (literal) => literal.length === byteLength && literal.startsWith(head)
    )
  )
}

/** Tool inputs are arbitrary JSON. Only recognize the complete preview emitted by boundToolInput. */
export function isBoundedToolInput(input: unknown): boolean {
  if (!isPlainRecord(input) || input.truncated !== true || Object.keys(input).length !== 4) {
    return false
  }
  const { byteLength, digest, head } = input
  if (typeof head !== 'string' || typeof digest !== 'string' || typeof byteLength !== 'number') {
    return false
  }
  return byteLength === 0
    ? head === UNSERIALIZABLE_INPUT && digest === digestPayload('')
    : Number.isSafeInteger(byteLength) &&
        byteLength > Buffer.byteLength(head, 'utf8') &&
        /^[0-9a-f]{64}$/.test(digest) &&
        canStartToolInput(head, byteLength)
}

export function boundToolInput(input: unknown, limits: JournalPayloadLimits): unknown {
  let encoded: string
  try {
    encoded = JSON.stringify(input) ?? 'null'
  } catch {
    return {
      truncated: true,
      byteLength: 0,
      digest: digestPayload(''),
      head: UNSERIALIZABLE_INPUT
    }
  }
  const bounded = boundPayload(encoded, limits)
  return bounded.truncated
    ? {
        truncated: true,
        byteLength: bounded.byteLength,
        digest: bounded.digest,
        head: bounded.head
      }
    : input
}

function clipUtf8(buffer: Buffer, maxBytes: number): string {
  let end = maxBytes
  // Backtrack over continuation bytes to avoid splitting a UTF-8 code point.
  while (end > 0 && (buffer[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1
  }
  return buffer.subarray(0, end).toString('utf8')
}

/** Bound bulk-bearing blocks on import while keeping assistant prose whole. */
export function boundLegacyImportBlock(
  block: NativeChatBlock,
  limits: JournalPayloadLimits,
  role: NativeChatRole
): NativeChatBlock {
  if (block.type === 'text') {
    if (role === 'assistant') {
      return block
    }
    return { ...block, text: boundInlineText(block.text, limits).text }
  }
  if (block.type === 'tool-result') {
    return { ...block, output: boundInlineText(block.output, limits).text }
  }
  if (block.type === 'tool-call') {
    return { ...block, input: boundToolInput(block.input, limits) }
  }
  if (block.type === 'subagent-group') {
    return {
      ...block,
      agents: block.agents.slice(0, MAX_LEGACY_IMPORT_SUBAGENTS).map((agent) => ({
        ...agent,
        // Digest-based roster IDs keep children with shared prefixes distinct.
        id: boundSubagentEntryId(agent.id),
        label: boundInlineText(agent.label, limits).text
      }))
    }
  }
  return block
}

export function boundLegacyImportBody(
  body: AgentJournalItemBody,
  limits: JournalPayloadLimits
): AgentJournalItemBody {
  if (body.kind === 'message') {
    return {
      ...body,
      blocks: body.blocks.map((block) => boundLegacyImportBlock(block, limits, body.role))
    }
  }
  if (body.kind === 'tool-call') {
    return {
      ...body,
      input: boundToolInput(body.input, limits),
      ...(body.output ? { output: boundPayload(body.output.head, limits) } : {})
    }
  }
  if (body.kind === 'diff') {
    return { ...body, patch: boundPayload(body.patch.head, limits) }
  }
  return body
}
