import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { createClaudeReusedMessageIdObserver } from './claude-reused-message-ids'
import { isClaudeConversationEntry } from './claude-conversation-fork-boundary'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { open } from 'node:fs/promises'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'

// Read backward to the saved leaf so catch-up costs only the appended stretch, not the whole conversation.

let detachedReads = 0
const CHUNK_BYTES = 64 * 1024
/** The byte budget for a single tail read. */
export const CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES = 16 * 1024 * 1024

export type ClaudeTranscriptTail = {
  /** The main chain from the saved leaf (exclusive) to the newest row, oldest first. */
  rows: Record<string, unknown>[]
  // The chain leaves this stretch before the saved leaf, indicating an external rewind or edit.
  rewound: boolean
  /** The read budget ran out before the chain reached the saved leaf: older rows were not read. */
  partial?: true
}

/** By default a missing leaf declines the read. An opt-in caller can recover the newest turns. */
export async function readClaudeTranscriptTail(input: {
  signal?: AbortSignal
  filePath: string
  leafUuid: string
  maxBytes?: number
  maxRecords?: number
  /** Reject unterminated trailing lines or corrupt JSON in the suffix instead of skipping them. */
  strictSuffix?: boolean
  onInvalidSuffix?: () => void
  check: () => void
  onLeafAbsent?: () => void
  /** Past the budget, return the main chain read so far (`partial` unless it reaches the leaf). */
  newestWindow?: boolean
  /** Instead of `leafUuid`: a message whose saved text may be partial (a streamed block's), so the
   *  tail starts at its own rows, read again. */
  throughMessage?: string
  /** When known, the prompt that opened the saved block's turn. */
  throughPrompt?: string
}): Promise<ClaudeTranscriptTail | null> {
  const maxBytes = input.maxBytes ?? CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
  const maxRecords = input.maxRecords
  const strictSuffix = input.strictSuffix === true
  const { signal } = input
  signal?.throwIfAborted()
  if (strictSuffix && detachedReads >= 4) {
    throw new Error('Claude transcript reads stalled')
  }
  const opening = open(input.filePath, 'r')
  let pending: Promise<unknown> = opening
  const wait = <T>(op: Promise<T>) => {
    pending = op
    return waitForPromiseWithSignal(op, signal)
  }
  try {
    const handle = await wait(opening)
    input.check()
    const { size } = await wait(handle.stat())
    input.check()
    const newestFirst: Record<string, unknown>[] = []
    // The newest row of `throughMessage` read so far going backward: its earliest, once past it.
    const seen: { through?: Record<string, unknown>; parent?: string } = {}
    const fromMessage = (prior?: Record<string, unknown>) => {
      if (!seen.through) {
        return null
      }
      // Follow intervening tool results back to the saved prompt without importing those tools again.
      if (input.throughPrompt && seen.parent !== input.throughPrompt) {
        if (!prior || !isChainCandidate(prior) || prior.uuid !== seen.parent) {
          return null
        }
        if (isClaudeTranscriptRootPrompt(prior)) {
          delete seen.through
          return null
        }
        seen.parent = parentOf(prior)
        if (seen.parent !== input.throughPrompt) {
          return null
        }
      }
      const tail = mainChain(newestFirst.toReversed(), parentOf(seen.through))
      if (input.throughPrompt) {
        disambiguateBlockIds(tail.rows)
      }
      return tail
    }
    /** The tail once `row` ends it; null to read on (`row` is then part of it). */
    const ends = (row: Record<string, unknown>): ClaudeTranscriptTail | null => {
      if (input.throughMessage === undefined) {
        if (row.uuid !== input.leafUuid) {
          return null
        }
        const tail = mainChain(newestFirst.toReversed(), input.leafUuid)
        if (strictSuffix || input.newestWindow) {
          disambiguateBlockIds([row, ...tail.rows])
        }
        return tail
      }
      if (isChainCandidate(row) && claudeRecord(row.message)?.id === input.throughMessage) {
        seen.through = row
        seen.parent = parentOf(row)
        return null
      }
      return fromMessage(row)
    }
    let suffixInvalid = false
    const newestChain = (): ClaudeTranscriptTail | null => {
      if (!input.newestWindow || suffixInvalid) {
        return null
      }
      const { rows } = mainChain(newestFirst.toReversed(), input.leafUuid)
      // An unread parent cannot prove that the conversation was rewound.
      return { rows, rewound: false, partial: true }
    }
    // Retain split-line chunks newest first while reading backward.
    let pieces: Buffer[] = []
    // A last line without its newline is a write still landing; it is left for the next read.
    let complete = false
    const endLine = (): Record<string, unknown> | null => {
      const bytes = Buffer.concat(pieces.toReversed())
      pieces = []
      if (!complete) {
        complete = true
        if (hasNonWhitespace(bytes)) {
          suffixInvalid = true
        }
        return null
      }
      if (!hasNonWhitespace(bytes)) {
        return null
      }
      const row = parseRow(bytes)
      if (!row) {
        suffixInvalid = true
      }
      return row
    }
    let position = size
    while (position > 0) {
      input.check()
      if (size - position >= maxBytes) {
        return seen.through && input.throughPrompt ? fromMessage() : newestChain()
      }
      const length = Math.min(CHUNK_BYTES, position, maxBytes - (size - position))
      position -= length
      const chunk = Buffer.alloc(length)
      await wait(handle.read(chunk, 0, length, position))
      input.check()
      let end = length
      for (let index = length - 1; index >= 0; index -= 1) {
        if (chunk[index] !== 0x0a) {
          continue
        }
        pieces.push(chunk.subarray(index + 1, end))
        end = index
        const row = endLine()
        if (strictSuffix && suffixInvalid) {
          input.onInvalidSuffix?.()
          return null
        }
        const tail = row && ends(row)
        if (tail) {
          return tail
        }
        if (row && isChainCandidate(row)) {
          newestFirst.push(row)
          // A shorter record-limited window at rest could put older turns after newer ones on open.
          if (maxRecords !== undefined && newestFirst.length > maxRecords) {
            return null
          }
        }
      }
      pieces.push(chunk.subarray(0, end))
    }
    const first = endLine()
    if (strictSuffix && suffixInvalid) {
      input.onInvalidSuffix?.()
      return null
    }
    const tail = (first && ends(first)) ?? null
    if (tail) {
      return tail
    }
    if (first && isChainCandidate(first)) {
      newestFirst.push(first)
      if (maxRecords !== undefined && newestFirst.length > maxRecords) {
        return null
      }
    }
    if (seen.through) {
      return fromMessage()
    }
    input.onLeafAbsent?.()
    return null
  } finally {
    const close = () => opening.then((handle) => handle.close())
    if (signal?.aborted) {
      detachedReads++
      const release = () => {
        detachedReads--
      }
      void pending.then(close, close).then(release, release)
    } else {
      await waitForPromiseWithSignal(close(), signal)
    }
  }
}

function disambiguateBlockIds(rows: Record<string, unknown>[]): void {
  const ids = createClaudeReusedMessageIdObserver()
  const firstTurn = new Map<string, number>()
  let turn = 0
  for (const entry of rows) {
    if (isClaudeTranscriptRootPrompt(entry)) {
      turn++
    }
    const id = entry.type === 'assistant' && claudeRecord(entry.message)?.id
    if (typeof id === 'string' && id) {
      ids.observe(entry)
      firstTurn.set(id, firstTurn.get(id) ?? turn)
      if (ids.has(id) || firstTurn.get(id) !== turn) {
        delete entry.apiBlockIndex
      }
    }
  }
}

function hasNonWhitespace(bytes: Buffer): boolean {
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0a) {
      return true
    }
  }
  return false
}

function isChainCandidate(
  row: Record<string, unknown>
): row is Record<string, unknown> & { uuid: string } {
  return typeof row.uuid === 'string' && row.isSidechain !== true && row.parent_tool_use_id == null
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
    if (isChainCandidate(row)) {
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
    const parent = typeof row.parentUuid === 'string' ? row.parentUuid : row.logicalParentUuid
    if (parent === leafUuid) {
      break
    }
    const next = typeof parent === 'string' ? byUuid.get(parent) : undefined
    if (!next) {
      rewound = true
      break
    }
    row = next
  }
  return { rows: chain.toReversed(), rewound }
}
