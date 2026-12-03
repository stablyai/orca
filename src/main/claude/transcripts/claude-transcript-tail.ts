import { open } from 'node:fs/promises'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { CLAUDE_MESSAGE_PROBE_BATCH } from '../../native-chat/agent-session-journal/journal-reads'
import { visitSavedClaudeMessageProbeKeys } from './claude-saved-message-probe-keys'
import { mainChain, parentOf, type ClaudeTranscriptTail } from './claude-transcript-chain'

// Read backward to the saved leaf so catch-up costs only the appended stretch, not the whole conversation.

const CHUNK_BYTES = 64 * 1024
/** One read's budget; an outside stretch larger than this is not caught up. */
export const CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES = 16 * 1024 * 1024
const MAX_SAVED_MESSAGE_PROBES = CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES / 1024

type TranscriptRow = Record<string, unknown>
type TailFile = { filePath: string; maxBytes?: number; check: () => void }

/** The rows written after `leafUuid`, or null when its row is not within the budget. */
export async function readClaudeTranscriptTail(
  input: TailFile & {
    leafUuid: string
    onLeafAbsent?: () => void
    /** A derived leaf belongs to the running turn, so its terminal status is evidence too. */
    includeLeaf?: boolean
    /** Instead of `leafUuid`: a message whose saved text may be partial (a streamed block's), so the
     *  tail starts at its own rows, read again. */
    throughMessage?: string
  }
): Promise<ClaudeTranscriptTail | null> {
  const { leafUuid } = input
  const throughMessage =
    input.throughMessage ??
    (leafUuid.startsWith('block:')
      ? leafUuid.slice('block:'.length, leafUuid.lastIndexOf(':'))
      : undefined)
  const newestFirst: TranscriptRow[] = []
  let sawMessage = false
  const ends = (row: TranscriptRow): ClaudeTranscriptTail | null => {
    if (throughMessage === undefined) {
      if (row.uuid !== leafUuid) {
        return null
      }
      return tailAfterRow(row, newestFirst, input.includeLeaf)
    }
    if (claudeRecord(row.message)?.id === throughMessage) {
      sawMessage = true
      return null
    }
    return sawMessage ? throughTail(newestFirst, throughMessage, input.includeLeaf) : null
  }
  let result: ClaudeTranscriptTail | null = null
  const end = await visitClaudeTranscriptTail(input, (row) => {
    result = ends(row)
    if (result) {
      return true
    }
    newestFirst.push(row)
    return false
  })
  if (end === 'limit') {
    return null
  }
  if (result) {
    return result
  }
  if (sawMessage && throughMessage !== undefined) {
    return throughTail(newestFirst, throughMessage, input.includeLeaf)
  }
  input.onLeafAbsent?.()
  return null
}

/** On a probe miss, reuse the same read for whole-chain recovery if it fit the tail budget. */
export async function readClaudeTranscriptTailFromSavedMessage(
  input: TailFile & {
    providerSessionId: string
    includeLeaf: boolean
    maxProbes?: number
    readSavedMessageId: (itemIds: readonly string[]) => Promise<string | undefined>
  }
): Promise<{ tail: ClaudeTranscriptTail | null; recoveryRows?: TranscriptRow[] }> {
  const { providerSessionId } = input
  const newestFirst: TranscriptRow[] = []
  type Candidate = { key: string; index: number; through?: { id: string; end: number } }
  let pending: Candidate[] = []
  let remaining = Math.max(0, input.maxProbes ?? MAX_SAVED_MESSAGE_PROBES)
  let groupStart = 0
  let messageId: string | undefined
  let anchor: Candidate | undefined
  let trailingBytes: Buffer[] = []

  const collect = (hasStart: boolean) => {
    const end = newestFirst.length
    const through = hasStart && messageId !== undefined ? { id: messageId, end } : undefined
    for (let index = groupStart; index < end && remaining > 0; index += 1) {
      const row = newestFirst[index]!
      if (row.isSidechain === true || row.parent_tool_use_id != null) {
        continue
      }
      const streamedBlockIndex = through
        ? typeof row.apiBlockIndex === 'number'
          ? row.apiBlockIndex
          : end - index - 1
        : undefined
      visitSavedClaudeMessageProbeKeys(
        row,
        providerSessionId,
        streamedBlockIndex,
        (key, streamed) => {
          pending.push({ key, index, ...(streamed && through ? { through } : {}) })
          return --remaining > 0
        }
      )
    }
    groupStart = end
  }

  const probe = async (final: boolean) => {
    const candidates = pending
    const end = final
      ? candidates.length
      : candidates.length - (candidates.length % CLAUDE_MESSAGE_PROBE_BATCH)
    pending = candidates.slice(end)
    for (let index = 0; index < end; index += CLAUDE_MESSAGE_PROBE_BATCH) {
      input.check()
      const batch = candidates.slice(index, Math.min(index + CLAUDE_MESSAGE_PROBE_BATCH, end))
      const id = await input.readSavedMessageId(batch.map(({ key }) => key))
      input.check()
      if (id !== undefined) {
        anchor = batch.find(({ key }) => key === id)
        return true
      }
    }
    return false
  }

  const end = await visitClaudeTranscriptTail(
    input,
    (row, wholeFileFits) => {
      if (remaining > 0) {
        const nextMessageId = claudeRecord(row.message)?.id
        if (nextMessageId === undefined || nextMessageId !== messageId) {
          collect(true)
        }
        messageId = typeof nextMessageId === 'string' ? nextMessageId : undefined
      }
      newestFirst.push(row)
      if (remaining === 0) {
        return pending.length ? probe(true).then((hit) => hit || !wholeFileFits) : !wholeFileFits
      }
      return pending.length >= CLAUDE_MESSAGE_PROBE_BATCH ? probe(false) : false
    },
    (pieces) => {
      trailingBytes = pieces
    }
  )
  if (end !== 'stopped') {
    collect(end === 'start')
    await probe(true)
  }
  if (!anchor) {
    if (end !== 'start') {
      return { tail: null }
    }
    // Whole-file recovery accepts a complete JSON row even without its last newline.
    const last = parseRow(Buffer.concat(trailingBytes.toReversed()))
    const rows = newestFirst.toReversed()
    if (last) {
      rows.push(last)
    }
    return { tail: null, recoveryRows: mainChain(rows, '').rows }
  }
  if (anchor.through) {
    return {
      tail: throughTail(
        newestFirst.slice(0, anchor.through.end),
        anchor.through.id,
        input.includeLeaf
      )
    }
  }
  return {
    tail: tailAfterRow(
      newestFirst[anchor.index]!,
      newestFirst.slice(0, anchor.index),
      input.includeLeaf
    )
  }
}

function tailAfterRow(row: TranscriptRow, newestFirst: TranscriptRow[], includeLeaf?: boolean) {
  const after = newestFirst.toReversed()
  if (!includeLeaf) {
    return mainChain(after, String(row.uuid))
  }
  const tail = mainChain([row, ...after], parentOf(row))
  return tail.rows[0] === row ? tail : { ...tail, rewound: true }
}

function throughTail(newestFirst: TranscriptRow[], messageId: string, includeLeaf?: boolean) {
  const tail = mainChain(newestFirst.toReversed(), parentOf(newestFirst.at(-1)!))
  if (!includeLeaf) {
    return tail
  }
  if (claudeRecord(tail.rows[0]?.message)?.id !== messageId) {
    return { ...tail, rewound: true }
  }
  let index = 0
  // Older transcripts omit block indices. The saved message was read from its start.
  for (const entry of tail.rows) {
    if (claudeRecord(entry.message)?.id === messageId) {
      entry.apiBlockIndex ??= index
      index += 1
    }
  }
  return tail
}

async function visitClaudeTranscriptTail(
  input: TailFile,
  visit: (row: TranscriptRow, wholeFileFits: boolean) => boolean | Promise<boolean>,
  onTrailingBytes?: (pieces: Buffer[]) => void
): Promise<'start' | 'limit' | 'stopped'> {
  const maxBytes = input.maxBytes ?? CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
  const handle = await open(input.filePath, 'r')
  try {
    input.check()
    const { size } = await handle.stat()
    const wholeFileFits = size <= maxBytes
    input.check()
    // Retain split-line chunks newest first while reading backward.
    let pieces: Buffer[] = []
    // A last line without its newline is a write still landing; it is left for the next read.
    let complete = false
    const endLine = (): Record<string, unknown> | null => {
      if (!complete) {
        onTrailingBytes?.(pieces)
      }
      const row = complete ? parseRow(Buffer.concat(pieces.toReversed())) : null
      pieces = []
      complete = true
      return row
    }
    let position = size
    while (position > 0) {
      input.check()
      if (size - position >= maxBytes) {
        return 'limit'
      }
      const length = Math.min(CHUNK_BYTES, position, maxBytes - (size - position))
      position -= length
      const chunk = Buffer.alloc(length)
      await handle.read(chunk, 0, length, position)
      input.check()
      let end = length
      for (let index = length - 1; index >= 0; index -= 1) {
        if (chunk[index] !== 0x0a) {
          continue
        }
        pieces.push(chunk.subarray(index + 1, end))
        end = index
        const row = endLine()
        const stop = row && visit(row, wholeFileFits)
        if (typeof stop === 'boolean' ? stop : stop && (await stop)) {
          return 'stopped'
        }
      }
      pieces.push(chunk.subarray(0, end))
    }
    const first = endLine()
    return first && (await visit(first, wholeFileFits)) ? 'stopped' : 'start'
  } finally {
    await handle.close()
  }
}

function parseRow(bytes: Buffer): Record<string, unknown> | null {
  if (bytes.length === 0) {
    return null
  }
  try {
    return claudeRecord(JSON.parse(bytes.toString('utf8')))
  } catch {
    // A torn or foreign line is not part of the conversation.
    return null
  }
}
