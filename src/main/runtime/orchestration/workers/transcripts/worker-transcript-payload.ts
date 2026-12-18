import { createHash } from 'node:crypto'
import { audioPlaceholder } from '../../../../../shared/native-chat/media/native-chat-audio'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../shared/native-chat/native-chat-types'
import { boundSubagentEntryId } from '../../../../native-chat/subagent-entry-id-bounds'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { boundWorkerTranscriptActivityBlock } from './worker-transcript-activity-block-bounds'
import { replaceDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'

export const DEFAULT_WORKER_TRANSCRIPT_MESSAGE_LIMIT = 40
export const MAX_WORKER_TRANSCRIPT_MESSAGE_LIMIT = 50
const MAX_WORKER_TRANSCRIPT_BLOCKS = 6
const MAX_WORKER_TRANSCRIPT_BLOCK_CHARS = 1_200
const MAX_WORKER_TRANSCRIPT_INPUT_ITEMS = 20
const MAX_WORKER_TRANSCRIPT_INPUT_NODES = 100
// Bound all metadata independently of roster limits so roster tuning cannot silently widen other fields.
const MAX_WORKER_TRANSCRIPT_METADATA_CHARS = 512
const MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES = 512 * 1024
const TRUNCATION_MARKER = '\n… (truncated)'
const WIRE_SIZE_CLIPPED_WARNING = 'Transcript response was clipped to the wire-size limit.'

type TranscriptBoundState = {
  warnings: Set<string>
  clipped: boolean
}

export function clampWorkerTranscriptLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit) || (limit ?? 0) <= 0) {
    return DEFAULT_WORKER_TRANSCRIPT_MESSAGE_LIMIT
  }
  return Math.min(Math.floor(limit!), MAX_WORKER_TRANSCRIPT_MESSAGE_LIMIT)
}

export function boundWorkerTranscriptMessages(
  messages: readonly NativeChatMessage[],
  transcriptPath?: string
): {
  messages: NativeChatMessage[]
  limited: boolean
  warnings: string[]
} {
  const state: TranscriptBoundState = { warnings: new Set<string>(), clipped: false }
  const bounded: NativeChatMessage[] = []
  let bytes = 2
  for (const message of messages) {
    const next = boundMessage(message, transcriptPath, state)
    const serializedBytes = Buffer.byteLength(JSON.stringify(next), 'utf8') + 1
    if (bounded.length > 0 && bytes + serializedBytes > MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES) {
      markClipped(state, WIRE_SIZE_CLIPPED_WARNING)
      return { messages: bounded, limited: true, warnings: [...state.warnings] }
    }
    bounded.push(next)
    bytes += serializedBytes
  }
  return { messages: bounded, limited: state.clipped, warnings: [...state.warnings] }
}

/** Select the page, then bound it, so the byte budget trims only this page; resume at `end`.
 *  Omit `start` for an initial tail read: return the newest messages bounded newest-first, with `end` at EOF. */
export function pageWorkerTranscriptMessages(args: {
  messages: readonly NativeChatMessage[]
  start: number | undefined
  limit: number | undefined
  /** Archives were bounded when saved; bounding again would re-clip their markers. */
  alreadyBounded?: boolean
}): { messages: NativeChatMessage[]; end: number; limited: boolean; warnings: string[] } {
  const limit = clampWorkerTranscriptLimit(args.limit)
  if (args.start === undefined) {
    const sliceStart = Math.max(0, args.messages.length - limit)
    const selected = args.messages.slice(sliceStart)
    const page = args.alreadyBounded
      ? { messages: selected, limited: false, warnings: [] }
      : boundWorkerTranscriptNewest(selected)
    return {
      messages: page.messages,
      end: args.messages.length,
      limited: page.limited || sliceStart > 0,
      warnings: page.warnings
    }
  }
  const start = Math.min(args.start, args.messages.length)
  const selected = args.messages.slice(start, start + limit)
  const page = args.alreadyBounded
    ? { messages: selected, limited: false, warnings: [] }
    : boundWorkerTranscriptMessages(selected)
  const end = start + page.messages.length
  return {
    messages: page.messages,
    end,
    limited: page.limited || end < args.messages.length,
    warnings: page.warnings
  }
}

/** Apply message bounds newest-first for archives; forward-page head bounds would lose the worker's final answer. */
export function boundWorkerTranscriptTail(
  messages: readonly NativeChatMessage[],
  maxBytes: number
): { messages: NativeChatMessage[]; limited: boolean; warnings: string[] } {
  const tail = boundNewestFirst(messages, maxBytes, undefined)
  return { messages: tail.messages, limited: tail.cut, warnings: tail.warnings }
}

/** A first page is the transcript's newest messages, so the byte budget drops its oldest, never the latest work. */
export function boundWorkerTranscriptNewest(
  messages: readonly NativeChatMessage[],
  transcriptPath?: string
): { messages: NativeChatMessage[]; limited: boolean; warnings: string[] } {
  const tail = boundNewestFirst(messages, MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES, transcriptPath)
  return {
    messages: tail.messages,
    limited: tail.cut || tail.clipped,
    warnings: tail.cut ? [...new Set([...tail.warnings, WIRE_SIZE_CLIPPED_WARNING])] : tail.warnings
  }
}

function boundNewestFirst(
  messages: readonly NativeChatMessage[],
  maxBytes: number,
  transcriptPath: string | undefined
): { messages: NativeChatMessage[]; cut: boolean; clipped: boolean; warnings: string[] } {
  const state: TranscriptBoundState = { warnings: new Set<string>(), clipped: false }
  const keptReversed: NativeChatMessage[] = []
  let bytes = 2
  let cut = false
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const next = boundMessage(messages[index]!, transcriptPath, state)
    const serializedBytes = Buffer.byteLength(JSON.stringify(next), 'utf8') + 1
    if (keptReversed.length > 0 && bytes + serializedBytes > maxBytes) {
      cut = true
      break
    }
    keptReversed.push(next)
    bytes += serializedBytes
  }
  keptReversed.reverse()
  return { messages: keptReversed, cut, clipped: state.clipped, warnings: [...state.warnings] }
}

function boundMessage(
  message: NativeChatMessage,
  transcriptPath: string | undefined,
  state: TranscriptBoundState
): NativeChatMessage {
  const blocks = message.blocks.slice(0, MAX_WORKER_TRANSCRIPT_BLOCKS)
  if (blocks.length < message.blocks.length) {
    markClipped(state, 'Some transcript blocks were omitted from oversized messages.')
  }
  // The journal position only orders a live list; a worker read is already in order.
  const { journalPosition: _journalPosition, ...served } = message
  return {
    ...served,
    id: boundIdentifier(message.id, transcriptPath, state),
    ...(message.turnId ? { turnId: boundIdentifier(message.turnId, transcriptPath, state) } : {}),
    ...(message.parentId
      ? { parentId: boundIdentifier(message.parentId, transcriptPath, state) }
      : {}),
    blocks: blocks.map((block) => boundBlock(block, state))
  }
}

function boundBlock(block: NativeChatBlock, state: TranscriptBoundState): NativeChatBlock {
  switch (block.type) {
    case 'audio':
      return audioPlaceholder()
    case 'text':
      return { ...block, text: clipText(block.text, state) }
    case 'tool-result':
      return { ...block, output: clipText(block.output, state) }
    case 'tool-call': {
      const remaining = MAX_WORKER_TRANSCRIPT_BLOCK_CHARS
      const nodes = MAX_WORKER_TRANSCRIPT_INPUT_NODES
      return {
        ...block,
        name: clipMetadata(block.name, state),
        input: boundToolInput(block.input, { remaining, nodes }, 0, state)
      }
    }
    case 'subagent-group':
    case 'subagent':
    case 'background-task':
      return boundWorkerTranscriptActivityBlock(block, {
        clipMetadata: (value) => clipMetadata(value, state),
        clipText: (value) => clipText(value, state),
        boundEntryId: (value) => boundEntryId(value, state),
        markClipped: (warning) => markClipped(state, warning)
      })
    case 'image-ref':
      if (block.path || (block.url && isLocalFileLocator(block.url))) {
        markClipped(state, 'Local image paths were omitted from transcript output.')
        return { type: 'image-ref', ...(block.alt ? { alt: clipText(block.alt, state) } : {}) }
      }
      return {
        ...block,
        ...(block.url ? { url: clipMetadata(block.url, state) } : {}),
        ...(block.alt ? { alt: clipText(block.alt, state) } : {})
      }
  }
}

function boundIdentifier(
  value: string,
  transcriptPath: string | undefined,
  state: TranscriptBoundState
): string {
  if (transcriptPath && value.includes(transcriptPath)) {
    state.warnings.add('Transcript-backed message identifiers were made opaque.')
    return `worker-message-${createHash('sha256').update(value).digest('base64url').slice(0, 32)}`
  }
  return clipMetadata(value, state)
}

function isLocalFileLocator(value: string): boolean {
  return (
    /^file:/i.test(value) ||
    /^[a-z]:[\\/]/i.test(value) ||
    value.startsWith('/') ||
    value.startsWith('\\\\')
  )
}

/** Digest oversized redacted roster keys instead of clipping, which could merge distinct entries. */
function boundEntryId(value: string, state: TranscriptBoundState): string {
  const redacted = redactSensitiveText(value, state.warnings)
  const bounded = boundSubagentEntryId(redacted)
  if (bounded !== redacted) {
    markClipped(state, 'Oversized transcript metadata was clipped.')
  }
  return bounded
}

function clipMetadata(value: string, state: TranscriptBoundState): string {
  const redacted = redactSensitiveText(value, state.warnings)
  if (redacted.length <= MAX_WORKER_TRANSCRIPT_METADATA_CHARS) {
    return redacted
  }
  markClipped(state, 'Oversized transcript metadata was clipped.')
  return sliceAtCodeUnitLimit(redacted, MAX_WORKER_TRANSCRIPT_METADATA_CHARS)
}

function clipText(value: string, state: TranscriptBoundState): string {
  const redacted = redactSensitiveText(value, state.warnings)
  if (redacted.length <= MAX_WORKER_TRANSCRIPT_BLOCK_CHARS) {
    return redacted
  }
  markClipped(state, 'Oversized transcript text was clipped.')
  return `${sliceAtCodeUnitLimit(redacted, MAX_WORKER_TRANSCRIPT_BLOCK_CHARS)}${TRUNCATION_MARKER}`
}

function boundToolInput(
  value: unknown,
  budget: { remaining: number; nodes: number },
  depth: number,
  state: TranscriptBoundState
): unknown {
  budget.nodes--
  if (budget.nodes < 0 || budget.remaining <= 0) {
    markClipped(state, 'Oversized tool input was clipped.')
    return '… (truncated)'
  }
  if (typeof value === 'string') {
    const redacted = redactSensitiveText(value, state.warnings)
    const length = Math.min(redacted.length, budget.remaining)
    budget.remaining -= length
    if (length < redacted.length) {
      markClipped(state, 'Oversized tool input was clipped.')
      return `${sliceAtCodeUnitLimit(redacted, length)}… (truncated)`
    }
    return redacted
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  if (depth >= 5) {
    markClipped(state, 'Deep tool input was clipped.')
    return '… (truncated)'
  }
  if (Array.isArray(value)) {
    const result = value
      .slice(0, MAX_WORKER_TRANSCRIPT_INPUT_ITEMS)
      .map((item) => boundToolInput(item, budget, depth + 1, state))
    if (value.length > MAX_WORKER_TRANSCRIPT_INPUT_ITEMS) {
      markClipped(state, 'Oversized tool input was clipped.')
      result.push('… (truncated)')
    }
    return result
  }
  const result: Record<string, unknown> = Object.create(null)
  let count = 0
  for (const [rawKey, entry] of Object.entries(value)) {
    if (count >= MAX_WORKER_TRANSCRIPT_INPUT_ITEMS || budget.remaining <= 0) {
      markClipped(state, 'Oversized tool input was clipped.')
      result['…'] = 'truncated'
      break
    }
    const redactedKey = redactSensitiveText(rawKey, state.warnings)
    const key = sliceAtCodeUnitLimit(redactedKey, Math.min(budget.remaining, 128))
    if (key.length < redactedKey.length) {
      markClipped(state, 'Oversized tool input was clipped.')
    }
    budget.remaining -= key.length
    result[key] = boundToolInput(entry, budget, depth + 1, state)
    count++
  }
  return result
}

function markClipped(state: TranscriptBoundState, warning: string): void {
  state.clipped = true
  state.warnings.add(warning)
}

function redactSensitiveText(value: string, warnings: Set<string>): string {
  const result = replaceDispatchCapabilities(value)
  if (!result.redacted) {
    return result.value
  }
  warnings.add('Dispatch capability tokens were redacted from transcript output.')
  return result.value
}
