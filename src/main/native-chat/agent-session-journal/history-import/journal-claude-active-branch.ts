import { open, stat } from 'node:fs/promises'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import {
  decodeClaudeTranscriptLine,
  mayBeClaudeConversationEntry
} from '../../transcript-decoding/transcript-line-decoders-claude'
import { transcriptFallbackId } from '../../transcript-streaming/transcript-fallback-id'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  createClaudeBranchIndex,
  META,
  NOT_LEAF,
  OFF_BRANCH,
  SIDECHAIN,
  TOOL_RESULT,
  TURN
} from './journal-claude-branch-index'
import { createLegacyIdentityTracker } from './journal-legacy-identity'
import { replacementItem } from './journal-replacement-items'
import {
  MAX_LEGACY_IMPORT_RECORD_BYTES,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from './journal-transcript-import-limits'

// Import only the branch Claude resumes: index parent links without bodies, then decode the
// selected rows newest first until the retained budget is full.

const PAGE_BYTES = 256 * 1024
const CHAIN_TYPES = new Set(['user', 'assistant', 'progress', 'system', 'attachment'])

export class ClaudeTranscriptChangedError extends Error {
  constructor() {
    super('The saved Claude conversation changed while it was read. Try again.')
  }
}

export type ClaudeActiveBranchJob = {
  filePath: string
  agent: AgentType
  sessionId: string
  limits: JournalPayloadLimits
}

export async function readClaudeActiveBranch(
  job: ClaudeActiveBranchJob,
  check: () => void = () => {}
): Promise<{
  items: JournalReplacementItem[]
  sourceEmpty: boolean
  /** What the adopted-source observer reads: the last session id and first folder recorded. */
  sessionId: string | null
  cwd: string | null
}> {
  const named = await stat(job.filePath, { bigint: true })
  const handle = await open(job.filePath, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    if (opened.dev !== named.dev || opened.ino !== named.ino) {
      throw new ClaudeTranscriptChangedError()
    }
    if (opened.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('The saved Claude conversation is too large to open.')
    }
    const size = Number(opened.size)
    const page = Buffer.allocUnsafe(PAGE_BYTES)
    const read = async (into: Buffer, length: number, position: number) => {
      check()
      // Network mounts may return a read in parts; only end of file means the file shrank.
      for (let done = 0; done < length;) {
        const { bytesRead } = await handle.read(into, done, length - done, position + done)
        if (bytesRead === 0) {
          throw new ClaudeTranscriptChangedError()
        }
        done += bytesRead
      }
    }

    // Pass 1: frame lines by byte offset; keep only each row's branch fields.
    let branch: ReturnType<typeof createClaudeBranchIndex> | null = createClaudeBranchIndex()
    let sessionId: string | null = null
    let cwd: string | null = null
    let conversation = false
    let ordinal = 0
    const index = (bytes: Buffer, offset: number) => {
      const text = bytes.toString('utf8')
      const line = text.endsWith('\r') ? text.slice(0, -1) : text
      if (!line) {
        return
      }
      const lineOrdinal = ordinal++
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        conversation = true
        return
      }
      conversation ||= mayBeClaudeConversationEntry(parsed)
      const record = asRecord(parsed)
      if (!record) {
        return
      }
      sessionId = extractString(record.sessionId) ?? sessionId
      cwd ??= extractString(record.cwd)
      const type = record.type
      if (typeof record.uuid !== 'string' || typeof type !== 'string' || !CHAIN_TYPES.has(type)) {
        return
      }
      const message = asRecord(record.message)
      const content = Array.isArray(message?.content) ? message.content : []
      const toolIds = (kind: string, key: string) =>
        content.flatMap((part) => {
          const value = asRecord(part)?.type === kind ? asRecord(part)?.[key] : undefined
          return typeof value === 'string' ? [value] : []
        })
      const results =
        type === 'user' && record.parentUuid ? toolIds('tool_result', 'tool_use_id') : []
      const compactBoundary = type === 'system' && record.subtype === 'compact_boundary'
      const parent = typeof record.parentUuid === 'string' ? record.parentUuid : null
      const logicalParent =
        compactBoundary && parent === null && typeof record.logicalParentUuid === 'string'
          ? record.logicalParentUuid
          : null
      const flags =
        (record.isSidechain === true || record.teamName ? OFF_BRANCH : 0) |
        (record.isSidechain === true ? SIDECHAIN : 0) |
        (type === 'progress' || asRecord(record.attachment)?.type === 'fork_briefing'
          ? NOT_LEAF
          : 0) |
        (record.isMeta ? META : 0) |
        (type === 'user' || type === 'assistant' ? TURN : 0) |
        (results.length ? TOOL_RESULT : 0)
      branch?.add(
        [offset, bytes.length, lineOrdinal],
        record.uuid,
        parent,
        type === 'assistant' ? extractString(message?.id) : null,
        flags,
        {
          uses: type === 'assistant' ? toolIds('tool_use', 'id') : [],
          results,
          source: results.length ? extractString(record.sourceToolAssistantUUID) : null
        },
        logicalParent
      )
      if (!compactBoundary) {
        return
      }
      const kept = asRecord(record.compactMetadata)
      const messages = asRecord(kept?.preservedMessages)
      const segment = asRecord(kept?.preservedSegment)
      const logicalBoundary = logicalParent === null ? null : record.uuid
      if (typeof messages?.anchorUuid === 'string' && Array.isArray(messages.uuids)) {
        branch?.relink(messages.anchorUuid, messages.uuids.map(String), logicalBoundary)
      } else if (typeof segment?.anchorUuid === 'string') {
        const tail = extractString(segment.tailUuid)
        branch?.relink(
          segment.anchorUuid,
          { head: String(segment.headUuid), tail },
          logicalBoundary
        )
      }
    }
    // A record over the limit is never buffered; like a malformed line it drops off the branch.
    let carry: Buffer[] = []
    let oversized = false
    let lineStart = 0
    let firstOversizedOffset = Infinity
    for (let position = 0; position < size;) {
      const length = Math.min(PAGE_BYTES, size - position)
      await read(page, length, position)
      const view = page.subarray(0, length)
      let from = 0
      for (let newline = view.indexOf(10); newline !== -1; newline = view.indexOf(10, from)) {
        const piece = view.subarray(from, newline)
        if (oversized || position + newline - lineStart > MAX_LEGACY_IMPORT_RECORD_BYTES) {
          conversation = true
          firstOversizedOffset = Math.min(firstOversizedOffset, lineStart)
        } else {
          index(carry.length ? Buffer.concat([...carry, piece]) : piece, lineStart)
        }
        carry = []
        oversized = false
        lineStart = position + newline + 1
        from = newline + 1
      }
      position += length
      if (!oversized && from < length) {
        oversized = position - lineStart > MAX_LEGACY_IMPORT_RECORD_BYTES
        if (oversized) {
          carry = []
        } else {
          carry.push(Buffer.from(view.subarray(from)))
        }
      }
    }
    // A torn trailing write fails to parse and is skipped like any malformed line.
    if (oversized) {
      conversation = true
      firstOversizedOffset = Math.min(firstOversizedOffset, lineStart)
    } else if (carry.length) {
      index(Buffer.concat(carry), lineStart)
    }
    carry = []

    const selected = branch.select(firstOversizedOffset)
    // Free the index before decoding fills the retained budget.
    branch = null

    // Pass 2: decode newest first through one page cache until the budget is full.
    const tracker = createLegacyIdentityTracker({
      transcriptAgent: 'claude',
      agent: job.agent,
      sessionId: job.sessionId
    })
    const newestFirst: JournalReplacementItem[] = []
    let retainedBytes = 0
    let pageStart = 0
    let pageEnd = 0
    for (let at = selected.length - 3; at >= 0; at -= 3) {
      const [offset, length, ordinal] = selected.slice(at, at + 3)
      let bytes: Buffer
      if (offset >= pageStart && offset + length <= pageEnd) {
        bytes = page.subarray(offset - pageStart, offset - pageStart + length)
      } else if (length <= PAGE_BYTES) {
        pageEnd = offset + length
        pageStart = Math.max(0, pageEnd - PAGE_BYTES)
        await read(page, pageEnd - pageStart, pageStart)
        bytes = page.subarray(offset - pageStart, pageEnd - pageStart)
      } else {
        bytes = Buffer.allocUnsafe(length)
        await read(bytes, length, offset)
      }
      const text = bytes.toString('utf8')
      const line = text.endsWith('\r') ? text.slice(0, -1) : text
      const message = decodeClaudeTranscriptLine(line, transcriptFallbackId(job.filePath, offset))
      if (!message) {
        continue
      }
      const item = replacementItem(message, tracker.identify(line, ordinal), job.limits)
      const itemBytes = Buffer.byteLength(JSON.stringify(item))
      if (newestFirst.length > 0 && retainedBytes + itemBytes > MAX_LEGACY_IMPORT_RETAINED_BYTES) {
        break
      }
      newestFirst.push(item)
      retainedBytes += itemBytes
    }

    // Appends are fine; a shorter or replaced file means the offsets read may name other rows.
    const after = await handle.stat({ bigint: true })
    const renamed = await stat(job.filePath, { bigint: true }).catch(() => null)
    if (
      after.size < opened.size ||
      !renamed ||
      renamed.size < opened.size ||
      renamed.dev !== opened.dev ||
      renamed.ino !== opened.ino
    ) {
      throw new ClaudeTranscriptChangedError()
    }
    return {
      items: newestFirst.toReversed(),
      sourceEmpty: size === 0 || !(conversation || newestFirst.length > 0),
      sessionId,
      cwd
    }
  } finally {
    await handle.close()
  }
}
