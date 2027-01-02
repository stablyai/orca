import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { createClaudeReusedMessageIdObserver } from './claude-reused-message-ids'
import { isClaudeConversationEntry } from './claude-conversation-fork-boundary'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { open } from 'node:fs/promises'
import {
  claudeRecord,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

// Read backward to the saved leaf so catch-up costs only the appended stretch, not the whole conversation.

let detachedReads = 0
const CHUNK_BYTES = 64 * 1024
/** One read's budget; an outside stretch larger than this is not caught up whole. */
export const CLAUDE_TRANSCRIPT_TAIL_MAX_BYTES = 16 * 1024 * 1024
/** A cut tail's chain is planned synchronously, so a budget full of tiny rows must not stall main. */
const NEWEST_CHAIN_MAX_ROWS = 8_192

export type ClaudeTranscriptTail = {
  /** The main chain from the saved leaf (exclusive) to the newest row, oldest first. */
  rows: Record<string, unknown>[]
  // The chain leaves this stretch before the saved leaf, indicating an external rewind or edit.
  rewound: boolean
  /** The read budget ran out before the chain reached the saved leaf: older rows were not read. */
  partial?: true
  leafMessageId?: string
}

/** The rows written after `leafUuid`, or null when its row is not within the budget. */
export async function readClaudeTranscriptTail(input: {
  signal?: AbortSignal
  filePath: string
  leafUuid: string
  maxBytes?: number
  maxRecords?: number
  /** Reject unterminated trailing lines or corrupt JSON in the suffix instead of skipping them. */
  strictSuffix?: boolean
  requireLinearSession?: string
  /** Keep side-by-side tool calls and their results, which the main chain skips, in `rows`. */
  includeParallelCalls?: true
  expectedFile?: { ino: bigint; size: number; mtimeMs: number }
  onInvalidSuffix?: () => void
  check: () => void
  onLeafAbsent?: () => void
  /** Past the budget, return the newest main chain read (`partial` unless it reaches the leaf). */
  newestWindow?: boolean
  /** Instead of `leafUuid`: a message whose saved text may be partial (a streamed block's), so the
   *  tail starts at its own rows, read again. */
  throughMessage?: string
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
    const info = await wait(handle.stat({ bigint: true }))
    const size = Number(info.size)
    const expected = input.expectedFile
    if (
      expected &&
      (info.ino !== expected.ino ||
        size !== expected.size ||
        Number(info.mtimeNs) / 1_000_000 !== expected.mtimeMs)
    ) {
      throw new Error('Claude transcript changed before read')
    }
    input.check()
    const newestFirst: Record<string, unknown>[] = []
    // The newest row of `throughMessage` read so far going backward: its earliest, once past it.
    const seen: { through?: Record<string, unknown> } = {}
    /** The tail once `row` ends it; null to read on (`row` is then part of it). */
    const ends = (row: Record<string, unknown>): ClaudeTranscriptTail | null => {
      if (input.throughMessage === undefined) {
        if (row.uuid !== input.leafUuid) {
          return null
        }
        const tail = mainChain(newestFirst.toReversed(), input.leafUuid)
        if (input.includeParallelCalls) {
          tail.rows = withParallelCalls(tail.rows, newestFirst.toReversed())
        }
        if (input.requireLinearSession) {
          const chain = new Set(tail.rows)
          if (
            row.sessionId !== input.requireLinearSession ||
            newestFirst.some((entry) => isClaudeConversationEntry(entry) && !chain.has(entry))
          ) {
            tail.rewound = true
          }
        }
        if (strictSuffix) {
          const ids = createClaudeReusedMessageIdObserver()
          const firstTurn = new Map<string, number>()
          let turn = 0
          for (const entry of [row, ...tail.rows]) {
            if (isClaudeTranscriptRootPrompt(entry)) {
              turn++
            }
            const id = entry.type === 'assistant' && claudeRecord(entry.message)?.id
            if (typeof id === 'string' && id) {
              if (entry === row) {
                tail.leafMessageId = id
              }
              ids.observe(entry)
              firstTurn.set(id, firstTurn.get(id) ?? turn)
              if (ids.has(id) || firstTurn.get(id) !== turn) {
                delete entry.apiBlockIndex
              }
            }
          }
        }
        return tail
      }
      if (claudeRecord(row.message)?.id === input.throughMessage) {
        seen.through = row
        return null
      }
      return seen.through ? mainChain(newestFirst.toReversed(), parentOf(seen.through)) : null
    }
    const newestChain = (): ClaudeTranscriptTail => {
      const through = seen.through ? parentOf(seen.through) : ''
      return newestMainChain(
        newestFirst,
        input.throughMessage === undefined ? input.leafUuid : through
      )
    }
    // Retain split-line chunks newest first while reading backward.
    let pieces: Buffer[] = []
    // A last line without its newline is a write still landing; it is left for the next read.
    let complete = false
    let suffixInvalid = false
    const endLine = (): Record<string, unknown> | null => {
      const bytes = Buffer.concat(pieces.toReversed())
      pieces = []
      if (!complete) {
        complete = true
        if (strictSuffix && hasNonWhitespace(bytes)) {
          suffixInvalid = true
        }
        return null
      }
      if (!hasNonWhitespace(bytes)) {
        return null
      }
      const row = parseRow(bytes)
      if (!row && strictSuffix) {
        suffixInvalid = true
      }
      return row
    }
    let position = size
    while (position > 0) {
      input.check()
      if (size - position >= maxBytes) {
        return input.newestWindow ? newestChain() : null
      }
      const length = Math.min(CHUNK_BYTES, position)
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
        if (suffixInvalid) {
          input.onInvalidSuffix?.()
          return null
        }
        const tail = row && ends(row)
        if (tail) {
          return tail
        }
        if (row) {
          newestFirst.push(row)
          if (maxRecords !== undefined && newestFirst.length > maxRecords) {
            return null
          }
        }
      }
      pieces.push(chunk.subarray(0, end))
    }
    const first = endLine()
    if (suffixInvalid) {
      input.onInvalidSuffix?.()
      return null
    }
    const tail = (first && ends(first)) ?? null
    if (tail) {
      return tail
    }
    if (first) {
      newestFirst.push(first)
      if (maxRecords !== undefined && newestFirst.length > maxRecords) {
        return null
      }
    }
    if (seen.through) {
      return mainChain(newestFirst.toReversed(), parentOf(seen.through))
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

function hasNonWhitespace(bytes: Buffer): boolean {
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0a) {
      return true
    }
  }
  return false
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

/** Claude links each result to its own call, so the chain passes through only one of several calls
 *  made together. Their rows share the message id or answer one of its calls. */
function withParallelCalls(
  chain: readonly Record<string, unknown>[],
  rows: readonly Record<string, unknown>[]
): Record<string, unknown>[] {
  const kept = new Set(chain)
  const uuids = new Set<unknown>()
  const messageIds = new Set<string>()
  const callIds = new Set<string>()
  const keep = (row: Record<string, unknown>) => {
    kept.add(row)
    uuids.add(row.uuid)
    const envelope = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (envelope?.role === 'assistant') {
      if (envelope.messageId) {
        messageIds.add(envelope.messageId)
      }
      claudeToolUses(envelope).forEach(({ id }) => callIds.add(id))
    }
  }
  chain.forEach(keep)
  for (const row of rows) {
    if (kept.has(row) || !isClaudeConversationEntry(row)) {
      continue
    }
    const envelope = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    const joins =
      envelope?.role === 'assistant'
        ? envelope.messageId !== null && messageIds.has(envelope.messageId)
        : envelope?.role === 'user'
          ? claudeToolResults(envelope).some(({ toolUseId }) => callIds.has(toolUseId))
          : // Hook output hangs off the result it follows.
            row.type === 'attachment' && uuids.has(row.parentUuid)
    if (joins) {
      keep(row)
    }
  }
  return rows.filter((row) => kept.has(row))
}

/** `mainChain` for a cut read: one pass, as Claude writes a parent before its children. */
function newestMainChain(
  newestFirst: readonly Record<string, unknown>[],
  leafUuid: string
): ClaudeTranscriptTail {
  const chain: Record<string, unknown>[] = []
  const tail = (end: { rewound: boolean; partial?: true }) => ({ rows: chain.toReversed(), ...end })
  let parent: string | null = null
  for (const row of newestFirst) {
    const linked =
      parent === null
        ? isClaudeConversationEntry(row)
        : row.uuid === parent && row.isSidechain !== true && row.parent_tool_use_id == null
    if (!linked) {
      continue
    }
    // Older Claude versions link progress rows into the chain; they carry no conversation.
    if (row.type !== 'progress') {
      chain.push(row)
    }
    parent = parentOf(row)
    if (parent === '') {
      return tail({ rewound: true, partial: true })
    }
    if (parent === leafUuid) {
      return tail({ rewound: false })
    }
    if (chain.length === NEWEST_CHAIN_MAX_ROWS) {
      break
    }
  }
  return tail({ rewound: false, partial: true })
}
