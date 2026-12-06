import { isClaudeConversationEntry } from './claude-conversation-fork-boundary'
import { open } from 'node:fs/promises'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'

// Read backward to the saved leaf so catch-up costs only the appended stretch, not the whole conversation.

const CHUNK_BYTES = 64 * 1024
/** One read's budget; an outside stretch larger than this is not caught up. */
export const CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES = 16 * 1024 * 1024

export type ClaudeTranscriptTail = {
  /** The main chain from the saved leaf (exclusive) to the newest row, oldest first. */
  rows: Record<string, unknown>[]
  // The chain leaves this stretch before the saved leaf, indicating an external rewind or edit.
  rewound: boolean
  /** The stopping leaf row when matched by uuid, so catch-up can observe its message id too. */
  leafRow?: Record<string, unknown>
  /** Immediate causal parent of the `throughMessage` anchor, when matched by `throughMessage`. */
  throughAnchorParent?: { uuid: string; row?: Record<string, unknown> }
}

/** The rows written after `leafUuid`, or null when its row is not within the budget. */
export async function readClaudeTranscriptTail(input: {
  filePath: string
  leafUuid: string
  maxBytes?: number
  check: () => void
  onLeafAbsent?: () => void
  /** Instead of `leafUuid`: a message whose saved text may be partial (a streamed block's), so the
   *  tail starts at its own rows, read again. */
  throughMessage?: string
  /** Called when `throughMessage` appears on an earlier message too, proving it cannot anchor. */
  onReusedThrough?: (messageId: string) => void
  /** When true, return the newest tail even if `throughMessage` was reused (caller marks it reused). */
  keepReusedTail?: boolean
}): Promise<ClaudeTranscriptTail | null> {
  const maxBytes = input.maxBytes ?? CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES
  const handle = await open(input.filePath, 'r')
  try {
    input.check()
    const { size } = await handle.stat()
    input.check()
    const newestFirst: Record<string, unknown>[] = []
    const throughMarker =
      input.throughMessage !== undefined ? Buffer.from(JSON.stringify(input.throughMessage)) : null
    // The newest row of `throughMessage` read so far going backward: its earliest, once past it.
    const seen: {
      through?: Record<string, unknown>
      throughUuid?: string
      throughParentUuid?: string
      throughRequestId?: string
      throughMinIndex?: number
      tail?: ClaudeTranscriptTail
      reused?: boolean
    } = {}
    const markReused = (tail: ClaudeTranscriptTail): ClaudeTranscriptTail | null => {
      seen.reused = true
      if (input.throughMessage !== undefined) {
        input.onReusedThrough?.(input.throughMessage)
      }
      input.onLeafAbsent?.()
      return input.keepReusedTail ? tail : null
    }
    /** The tail once `row` ends it; null to read on (`row` is then part of it). */
    const ends = (row: Record<string, unknown>): ClaudeTranscriptTail | null => {
      if (input.throughMessage === undefined) {
        return row.uuid === input.leafUuid
          ? { ...mainChain(newestFirst.toReversed(), input.leafUuid), leafRow: row }
          : null
      }
      if (row.isSidechain === true || row.parent_tool_use_id != null) {
        return null
      }
      const messageId = claudeRecord(row.message)?.id
      if (seen.tail) {
        if (messageId === input.throughMessage) {
          return markReused(seen.tail)
        }
        return isClaudeConversationEntry(row) && parentOf(row) === '' ? seen.tail : null
      }
      if (messageId === input.throughMessage) {
        const req =
          typeof row.requestId === 'string' && row.requestId.length > 0 ? row.requestId : undefined
        const idx = typeof row.apiBlockIndex === 'number' ? row.apiBlockIndex : undefined
        const uuid = typeof row.uuid === 'string' ? row.uuid : undefined
        if (seen.through) {
          const reqChanged = Boolean(req && seen.throughRequestId && req !== seen.throughRequestId)
          const indexReset =
            idx !== undefined &&
            seen.throughMinIndex !== undefined &&
            idx >= seen.throughMinIndex &&
            !(uuid && uuid === seen.throughUuid)
          const siblingOnSameParent = Boolean(
            uuid &&
            seen.throughUuid &&
            uuid !== seen.throughUuid &&
            parentOf(row) === seen.throughParentUuid &&
            idx === undefined
          )
          if (reqChanged || indexReset || siblingOnSameParent) {
            const tail = mainChain(newestFirst.toReversed(), parentOf(seen.through))
            seen.tail = tail
            return markReused(tail)
          }
        }
        seen.through = row
        seen.throughUuid = uuid
        seen.throughParentUuid = parentOf(row)
        if (req) {
          seen.throughRequestId = req
        }
        if (idx !== undefined) {
          seen.throughMinIndex = Math.min(seen.throughMinIndex ?? idx, idx)
        }
        return null
      }
      if (!seen.through || !isClaudeConversationEntry(row)) {
        return null
      }
      const anchorParentUuid = parentOf(seen.through)
      seen.tail = {
        ...mainChain(newestFirst.toReversed(), anchorParentUuid),
        ...(anchorParentUuid
          ? {
              throughAnchorParent: {
                uuid: anchorParentUuid,
                ...(row.uuid === anchorParentUuid ? { row } : {})
              }
            }
          : {})
      }
      return parentOf(row) === '' ? seen.tail : null
    }
    // Retain split-line chunks newest first while reading backward.
    let pieces: Buffer[] = []
    // A last line without its newline is a write still landing; it is left for the next read.
    let complete = false
    const endLine = (head?: Buffer): Record<string, unknown> | null => {
      const wasComplete = complete
      const saved = pieces
      pieces = []
      complete = true
      if (!wasComplete) {
        return null
      }
      const bytes =
        saved.length === 0
          ? (head ?? Buffer.alloc(0))
          : Buffer.concat(
              head && head.length > 0 ? [head, ...saved.toReversed()] : saved.toReversed()
            )
      // Once the anchor tail is built, only parse lines that actually mention `throughMessage`.
      if (seen.tail && throughMarker && !bytes.includes(throughMarker)) {
        return null
      }
      return parseRow(bytes)
    }
    let position = size
    while (position > 0) {
      input.check()
      if (size - position >= maxBytes) {
        return null
      }
      const length = Math.min(CHUNK_BYTES, position)
      position -= length
      const chunk = Buffer.alloc(length)
      await handle.read(chunk, 0, length, position)
      input.check()
      let end = length
      for (let index = length - 1; index >= 0; index -= 1) {
        if (chunk[index] !== 0x0a) {
          continue
        }
        const row = endLine(chunk.subarray(index + 1, end))
        end = index
        const tail = row && ends(row)
        if (seen.reused) {
          return tail ?? null
        }
        if (tail) {
          return tail
        }
        if (row && !seen.tail) {
          newestFirst.push(row)
        }
      }
      pieces.push(chunk.subarray(0, end))
      // Finish inspecting only the already-read chunk once anchored; catch-up verifies compatibility
      // against the saved row so large unique-id transcripts never pay extra disk reads.
      if (seen.tail && position > 0) {
        return seen.tail
      }
    }
    const first = endLine()
    const tail = (first && ends(first)) ?? null
    if (seen.reused) {
      return tail ?? null
    }
    if (tail) {
      return tail
    }
    if (first && !seen.tail) {
      newestFirst.push(first)
    }
    if (seen.tail) {
      return seen.tail
    }
    if (seen.through) {
      return mainChain(newestFirst.toReversed(), parentOf(seen.through))
    }
    input.onLeafAbsent?.()
    return null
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

/** A saved streamed block's message may have been cut short: its rows are read again. */
export function claudeTranscriptLeaf(key: string): { throughMessage?: string } {
  return key.startsWith('block:')
    ? { throughMessage: key.slice('block:'.length, key.lastIndexOf(':')) }
    : {}
}
