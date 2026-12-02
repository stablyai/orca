import { isClaudeConversationEntry } from './claude-conversation-fork-boundary'
import { open } from 'node:fs/promises'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { CLAUDE_MESSAGE_PROBE_BATCH } from '../../native-chat/agent-session-journal/journal-reads'
import { claudeTranscriptItemKeys } from './claude-transcript-item-reader'

// Read backward to the saved leaf so catch-up costs only the appended stretch, not the whole conversation.

const CHUNK_BYTES = 64 * 1024
/** One read's budget; an outside stretch larger than this is not caught up. */
export const CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES = 16 * 1024 * 1024
const MAX_SAVED_MESSAGE_PROBES = CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES / 1024

type TranscriptRow = Record<string, unknown>
type TailFile = { filePath: string; maxBytes?: number; check: () => void }

export type ClaudeTranscriptTail = {
  /** The main chain from the saved leaf (exclusive) to the newest row, oldest first. */
  rows: Record<string, unknown>[]
  // The chain leaves this stretch before the saved leaf, indicating an external rewind or edit.
  rewound: boolean
}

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

/** Find a saved root message with point probes, then reuse the rows already read for its tail. */
export async function readClaudeTranscriptTailFromSavedMessage(
  input: TailFile & {
    providerSessionId: string
    includeLeaf: boolean
    readSavedMessageId: (itemIds: readonly string[]) => Promise<string | undefined>
  }
): Promise<ClaudeTranscriptTail | null> {
  const { providerSessionId } = input
  const providerKey = agentJournalItemKey({
    provider: 'claude',
    sessionId: providerSessionId,
    uuid: ''
  })
  const blockKey = providerKey + encodeURIComponent('block:')
  const newestFirst: TranscriptRow[] = []
  type Candidate = { key: string; index: number; through?: { id: string; end: number } }
  let pending: Candidate[] = []
  let remaining = MAX_SAVED_MESSAGE_PROBES
  let groupStart = 0
  let messageId: string | undefined
  let anchor: Candidate | undefined

  const collect = (hasStart: boolean) => {
    const end = newestFirst.length
    const through = hasStart && messageId !== undefined ? { id: messageId, end } : undefined
    for (let index = groupStart; index < end && remaining > 0; index += 1) {
      const row = newestFirst[index]!
      if (row.isSidechain === true || row.parent_tool_use_id != null) {
        continue
      }
      const positioned =
        through && typeof row.apiBlockIndex !== 'number'
          ? { ...row, apiBlockIndex: end - index - 1 }
          : row
      for (const key of claudeTranscriptItemKeys(positioned, providerSessionId)) {
        if (!key.startsWith(providerKey)) {
          continue
        }
        const streamed = key.startsWith(blockKey)
        if (streamed && !through) {
          continue
        }
        pending.push({ key, index, ...(streamed && through ? { through } : {}) })
        if (--remaining === 0) {
          break
        }
      }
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
    return remaining === 0
  }

  const end = await visitClaudeTranscriptTail(input, (row) => {
    const nextMessageId = claudeRecord(row.message)?.id
    if (nextMessageId === undefined || nextMessageId !== messageId) {
      collect(true)
    }
    messageId = typeof nextMessageId === 'string' ? nextMessageId : undefined
    newestFirst.push(row)
    if (remaining === 0) {
      return probe(true)
    }
    return pending.length >= CLAUDE_MESSAGE_PROBE_BATCH ? probe(false) : false
  })
  if (end !== 'stopped') {
    collect(end === 'start')
    await probe(true)
  }
  if (!anchor) {
    return null
  }
  if (anchor.through) {
    return throughTail(
      newestFirst.slice(0, anchor.through.end),
      anchor.through.id,
      input.includeLeaf
    )
  }
  return tailAfterRow(
    newestFirst[anchor.index]!,
    newestFirst.slice(0, anchor.index),
    input.includeLeaf
  )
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
  visit: (row: TranscriptRow) => boolean | Promise<boolean>
): Promise<'start' | 'limit' | 'stopped'> {
  const maxBytes = input.maxBytes ?? CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
  const handle = await open(input.filePath, 'r')
  try {
    input.check()
    const { size } = await handle.stat()
    input.check()
    // Retain split-line chunks newest first while reading backward.
    let pieces: Buffer[] = []
    // A last line without its newline is a write still landing; it is left for the next read.
    let complete = false
    const endLine = (): Record<string, unknown> | null => {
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
        const stop = row && visit(row)
        if (typeof stop === 'boolean' ? stop : stop && (await stop)) {
          return 'stopped'
        }
      }
      pieces.push(chunk.subarray(0, end))
    }
    const first = endLine()
    return first && (await visit(first)) ? 'stopped' : 'start'
  } finally {
    await handle.close()
  }
}

function parentOf(row: Record<string, unknown>): string {
  const parent = typeof row.parentUuid === 'string' ? row.parentUuid : row.logicalParentUuid
  return typeof parent === 'string' ? parent : ''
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

/** Walk parent links back from the newest row; rows on other branches and sidechains drop out. */
export function mainChain(rows: Record<string, unknown>[], leafUuid: string): ClaudeTranscriptTail {
  const byUuid = new Map<string, Record<string, unknown>>()
  let newest: Record<string, unknown> | null = null
  for (const row of rows) {
    if (
      typeof row.uuid === 'string' &&
      row.isSidechain !== true &&
      row.parent_tool_use_id == null
    ) {
      byUuid.set(row.uuid, row)
      if (isClaudeConversationEntry(row)) {
        newest = row
      }
    }
  }
  const chain: Record<string, unknown>[] = []
  let rewound = false
  for (let row = newest; row;) {
    chain.push(row)
    // Each row is visited once, so a parent loop in a damaged file ends the walk.
    byUuid.delete(String(row.uuid))
    // A compaction boundary starts a fresh chain and names the one it continues.
    const parent = parentOf(row)
    if (parent === leafUuid) {
      break
    }
    const next = byUuid.get(parent)
    if (!next) {
      rewound = true
      break
    }
    row = next
  }
  return { rows: chain.toReversed(), rewound }
}
