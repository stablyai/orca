import { open } from 'node:fs/promises'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import {
  decodeClaudeTranscriptRecord,
  isClaudePreservedMetaUserRecord
} from '../../transcript-decoding/transcript-line-decoders-claude'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  adoptedTranscriptSourceObserver,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import type { ClaudeSelectedMessage } from './journal-claude-selection-entry'
import { claudeLegacyIdentity } from './journal-legacy-identity'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from './journal-legacy-transcript-stream'
import { replacementItem } from './journal-replacement-items'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from './journal-transcript-import-limits'

export type ClaudeRecordLocation = {
  offset: number
  length: number
  lineIndex: number
}

const GRAPH_TYPES = new Set(['user', 'assistant', 'system', 'progress', 'attachment'])
const NEWLINE = 0x0a
const CR = 0x0d

export function observeClaudeImport(
  filePath: string,
  source: AdoptedTranscriptSource | undefined,
  signal: AbortSignal
) {
  const authority =
    source &&
    adoptedTranscriptSourceObserver({
      agent: 'claude',
      filePath,
      source,
      maxSourceBytes: MAX_LEGACY_IMPORT_RECORD_BYTES,
      signal
    })
  const positions = new Map<string, ClaudeRecordLocation>()
  const queuedPositions = new Map<string, ClaudeRecordLocation>()
  const parentByUuid = new Map<string, string>()
  const preservedMetaUuids = new Set<string>()
  const toolIds = new Set<string>()
  let hostTransforms = false
  let lineIndex = 0
  let byteOffset = 0
  let pendingStart = 0
  let pendingChunks: Buffer[] = []
  let pendingBytes = 0

  function emitLine(lineBytes: Buffer, offset: number, length: number) {
    const trimmedLength = length > 0 && lineBytes[length - 1] === CR ? length - 1 : length
    if (trimmedLength === 0) {
      return
    }
    const content = lineBytes.subarray(0, trimmedLength).toString('utf8')
    const row = parseJsonObject(content)
    const currentIndex = lineIndex++
    authority?.observeRecord(row)
    if (!row) {
      return
    }
    const location: ClaudeRecordLocation = {
      offset,
      length: trimmedLength,
      lineIndex: currentIndex
    }
    if (row.type === 'host-row' && typeof row.rowUuid === 'string') {
      if (!positions.has(row.rowUuid)) {
        positions.set(row.rowUuid, location)
      }
      toolIds.add(row.rowUuid)
      hostTransforms = true
    }
    if (typeof row.uuid !== 'string') {
      return
    }
    if (typeof row.type === 'string' && GRAPH_TYPES.has(row.type)) {
      if (row.type !== 'progress') {
        positions.set(row.uuid, location)
      }
      if (row.isSidechain === true) {
        parentByUuid.delete(row.uuid)
        if (preservedMetaUuids.size > 0) {
          preservedMetaUuids.delete(row.uuid)
        }
      } else {
        if (typeof row.parentUuid === 'string') {
          parentByUuid.set(row.uuid, row.parentUuid)
        } else {
          parentByUuid.delete(row.uuid)
        }
        if (isClaudePreservedMetaUserRecord(row)) {
          preservedMetaUuids.add(row.uuid)
        } else if (preservedMetaUuids.size > 0) {
          preservedMetaUuids.delete(row.uuid)
        }
      }
    }
    const attachment = asRecord(row.attachment)
    const queued =
      row.type === 'system' && row.subtype === 'voice_call_talk'
        ? asRecord(asRecord(row.fold)?.command)
        : attachment?.type === 'queued_command'
          ? attachment
          : undefined
    if (typeof queued?.source_uuid === 'string') {
      queuedPositions.set(queued.source_uuid, location)
    }
    const blocks = asRecord(row.message)?.content
    if (
      Array.isArray(blocks) &&
      blocks.some((entry) => {
        const type = asRecord(entry)?.type
        return type === 'tool_use' || type === 'tool_result'
      })
    ) {
      toolIds.add(row.uuid)
    }
    hostTransforms ||=
      Array.isArray(row.hostHiddenToolUseIds) || typeof row.ranByToolUseId === 'string'
  }

  function assertRecordLimit(length: number) {
    if (length > MAX_LEGACY_IMPORT_RECORD_BYTES) {
      throw new Error(
        `Session transcript record exceeds ${MAX_LEGACY_IMPORT_RECORD_BYTES} byte limit`
      )
    }
  }

  function write(chunk: Buffer) {
    let cursor = 0
    while (cursor < chunk.length) {
      const nl = chunk.indexOf(NEWLINE, cursor)
      if (nl === -1) {
        const tail = chunk.subarray(cursor)
        const total = pendingBytes + tail.length
        assertRecordLimit(total)
        if (pendingChunks.length === 0) {
          pendingStart = byteOffset + cursor
        }
        // Copy tail so the caller's reusable read buffer can be overwritten.
        pendingChunks.push(Buffer.from(tail))
        pendingBytes = total
        break
      }
      const slice = chunk.subarray(cursor, nl)
      if (pendingChunks.length > 0) {
        const total = pendingBytes + slice.length
        assertRecordLimit(total)
        pendingChunks.push(slice)
        const combined = Buffer.concat(pendingChunks, total)
        pendingChunks = []
        pendingBytes = 0
        emitLine(combined, pendingStart, total)
      } else {
        assertRecordLimit(slice.length)
        emitLine(slice, byteOffset + cursor, slice.length)
      }
      cursor = nl + 1
    }
    byteOffset += chunk.length
  }

  return {
    write,
    async end() {
      if (pendingChunks.length > 0) {
        const combined = Buffer.concat(pendingChunks, pendingBytes)
        pendingChunks = []
        pendingBytes = 0
        emitLine(combined, pendingStart, combined.length)
      }
      if (lineIndex > 0) {
        await authority?.validate()
      }
    },
    hostTools: () => (hostTransforms ? [...toolIds] : []),
    locationMaps: () => ({ positions, queuedPositions, parentByUuid, preservedMetaUuids }),
    release() {
      positions.clear()
      queuedPositions.clear()
      parentByUuid.clear()
      preservedMetaUuids.clear()
      toolIds.clear()
    }
  }
}

/**
 * Project selected messages from newest to oldest and stop as soon as the 16 MiB window is full,
 * preserving exact keep-one semantics without decoding evicted history.
 */
export async function projectClaudeImportTailFirst(
  filePath: string,
  sessionId: string,
  selection: readonly ClaudeSelectedMessage[],
  locations: readonly ClaudeRecordLocation[],
  normalize: (rank: number) => Record<string, unknown> | undefined,
  signal?: AbortSignal
): Promise<JournalReplacementItem[]> {
  const handle = await open(filePath, 'r')
  const retainedReversed: JournalReplacementItem[] = []
  let totalBytes = 0
  let compaction: JournalReplacementItem | undefined
  let scratch = Buffer.allocUnsafe(64 * 1024)
  try {
    for (let rank = selection.length - 1; rank >= 0; rank--) {
      signal?.throwIfAborted()
      const loc = locations[rank]
      if (!loc) {
        throw new Error('The saved conversation has an unreadable selected message.')
      }
      if (scratch.length < loc.length) {
        scratch = Buffer.allocUnsafe(loc.length)
      }
      const { bytesRead } = await handle.read({
        buffer: scratch,
        offset: 0,
        length: loc.length,
        position: loc.offset
      })
      if (bytesRead !== loc.length) {
        throw new Error('The saved conversation has an unreadable selected message.')
      }
      const row = parseJsonObject(scratch.subarray(0, bytesRead).toString('utf8'))
      if (!row) {
        continue
      }
      const { queued, uuid } = selection[rank]!
      const normalized = normalize(rank)
      const record =
        queued && row.type === 'attachment' && asRecord(row.attachment)?.commandMode === 'prompt'
          ? {
              ...row,
              attachment: {
                ...asRecord(row.attachment),
                prompt: asRecord(normalized?.message)?.content
              }
            }
          : normalized
            ? { ...row, ...normalized }
            : row
      const identity = claudeLegacyIdentity(
        row.type === 'host-row' ? { ...row, uuid } : row,
        loc.lineIndex,
        'claude',
        sessionId
      )
      const message = decodeClaudeTranscriptRecord(record, `${filePath}#${loc.lineIndex + 1}`)
      if (message) {
        const item = replacementItem(message, identity, LEGACY_IMPORT_BLOCK_LIMITS)
        const itemBytes = Buffer.byteLength(JSON.stringify(item))
        if (
          retainedReversed.length > 0 &&
          totalBytes + itemBytes > MAX_LEGACY_IMPORT_RETAINED_BYTES
        ) {
          break
        }
        retainedReversed.push(item)
        totalBytes += itemBytes
        if (retainedReversed.length === 1 && totalBytes > MAX_LEGACY_IMPORT_RETAINED_BYTES) {
          break
        }
      } else if (
        !compaction &&
        row.type === 'system' &&
        row.subtype === 'compact_boundary' &&
        asRecord(row.compactMetadata)
      ) {
        compaction = {
          identity,
          body: { kind: 'status', text: 'Context compacted', presentation: 'compaction' },
          ownerFence: 0
        }
      }
    }
  } finally {
    await handle.close()
  }
  retainedReversed.reverse()
  return retainedReversed.length === 0 && compaction ? [compaction] : retainedReversed
}
