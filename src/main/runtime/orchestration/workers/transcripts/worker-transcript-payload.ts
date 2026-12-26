import { createHash } from 'node:crypto'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTextBlock,
  NativeChatToolCallBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { boundSubagentEntryId } from '../../../../native-chat/subagent-entry-id-bounds'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { boundWorkerTranscriptActivityBlock } from './worker-transcript-activity-block-bounds'
import { replaceDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'

export const DEFAULT_WORKER_TRANSCRIPT_MESSAGE_LIMIT = 40
export const MAX_WORKER_TRANSCRIPT_MESSAGE_LIMIT = 50
const MAX_WORKER_TRANSCRIPT_BLOCKS = 6
export const MAX_WORKER_TRANSCRIPT_BLOCK_CHARS = 1_200
const MAX_WORKER_TRANSCRIPT_INPUT_ITEMS = 20
export const MAX_WORKER_TRANSCRIPT_INPUT_NODES = 100
// Bound all metadata independently of roster limits so roster tuning cannot silently widen other fields.
const MAX_WORKER_TRANSCRIPT_METADATA_CHARS = 512
export const MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES = 512 * 1024
export const TRUNCATION_MARKER = '\n… (truncated)'
export const WIRE_SIZE_CLIPPED_WARNING = 'Transcript response was clipped to the wire-size limit.'

/** `whole`: only what a message's `agent read` entry shows, like a chat's entries: its text,
 *  whole, and its tool calls' names and states; `clipped`: the compact form worker reads keep. */
export type TranscriptTextForm = 'clipped' | 'whole'

/** The blocks a transcript message's `agent read` entry reads. */
export function transcriptEntryBlocks(
  message: NativeChatMessage
): (NativeChatTextBlock | NativeChatToolCallBlock)[] {
  return message.role === 'reasoning' || message.role === 'tool'
    ? []
    : message.blocks.filter(
        (block): block is NativeChatTextBlock | NativeChatToolCallBlock =>
          block.type === 'text' || block.type === 'tool-call'
      )
}

export type TranscriptBoundState = {
  warnings: Set<string>
  clipped: boolean
  /** The message being bounded lost a block or text a reader would show. */
  shownContentCut?: boolean
}

export function clampWorkerTranscriptLimit(
  limit: number | undefined,
  max = MAX_WORKER_TRANSCRIPT_MESSAGE_LIMIT
): number {
  if (!Number.isFinite(limit) || (limit ?? 0) <= 0) {
    return DEFAULT_WORKER_TRANSCRIPT_MESSAGE_LIMIT
  }
  return Math.min(Math.floor(limit!), max)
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

export function boundMessage(
  message: NativeChatMessage,
  transcriptPath: string | undefined,
  state: TranscriptBoundState,
  textForm: TranscriptTextForm = 'clipped'
): NativeChatMessage {
  // `whole` keeps only what an entry reads, so the page budget measures what the reader gets.
  const entryBlocks =
    textForm === 'whole'
      ? transcriptEntryBlocks(message).map((block) => entryBlock(block, state.warnings))
      : null
  const blocks = message.blocks.slice(0, MAX_WORKER_TRANSCRIPT_BLOCKS)
  if (!entryBlocks && blocks.length < message.blocks.length) {
    markClipped(state, 'Some transcript blocks were omitted from oversized messages.')
    state.shownContentCut = true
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
    blocks: entryBlocks ?? blocks.map((block) => boundBlock(block, state))
  }
}

/** A block as its entry reads it: text whole, a tool call as its name and state. */
function entryBlock(
  block: NativeChatTextBlock | NativeChatToolCallBlock,
  warnings: Set<string>
): NativeChatBlock {
  if (block.type === 'text') {
    return { ...block, text: redactSensitiveText(block.text, warnings) }
  }
  return {
    type: 'tool-call',
    name: redactSensitiveText(block.name, warnings),
    input: null,
    ...(block.state ? { state: block.state } : {})
  }
}

function boundBlock(block: NativeChatBlock, state: TranscriptBoundState): NativeChatBlock {
  if (block.type === 'tool-result') {
    return { ...block, output: clipText(block.output, state) }
  }
  if (block.type === 'tool-call') {
    const budget = {
      remaining: MAX_WORKER_TRANSCRIPT_BLOCK_CHARS,
      nodes: MAX_WORKER_TRANSCRIPT_INPUT_NODES
    }
    return {
      ...block,
      name: clipMetadata(block.name, state),
      input: boundToolInput(block.input, budget, 0, state)
    }
  }
  if (
    block.type === 'text' ||
    block.type === 'subagent-group' ||
    block.type === 'subagent' ||
    block.type === 'background-task'
  ) {
    const bounded = boundWorkerTranscriptActivityBlock(block, {
      clipMetadata: (value) => clipMetadata(value, state),
      clipText: (value) => clipText(value, state),
      boundEntryId: (value) => boundEntryId(value, state),
      markClipped: (warning) => markClipped(state, warning)
    })
    if (bounded.type === 'text') {
      state.shownContentCut ||= bounded.text.length > MAX_WORKER_TRANSCRIPT_BLOCK_CHARS
    }
    return bounded
  }
  if (block.path || (block.url && isLocalFileLocator(block.url))) {
    markClipped(state, 'Local image paths were omitted from transcript output.')
    return {
      type: 'image-ref',
      ...(block.alt ? { alt: clipText(block.alt, state) } : {})
    }
  }
  return {
    ...block,
    ...(block.url ? { url: clipMetadata(block.url, state) } : {}),
    ...(block.alt ? { alt: clipText(block.alt, state) } : {})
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

export function boundToolInput(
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

/** The message being bounded lost text a reader would show. */
export function markShownTextCut(state: TranscriptBoundState): void {
  markClipped(state, 'Oversized transcript text was clipped.')
  state.shownContentCut = true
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
