import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { decodeClaudeTranscriptRecord } from '../../transcript-decoding/transcript-line-decoders-claude'
import { createTranscriptLineFramer } from '../../transcript-streaming/transcript-stream-lines'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  adoptedTranscriptSourceObserver,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import type { ClaudeSelectedMessage } from './journal-claude-selection-entry'
import { claudeLegacyIdentity } from './journal-legacy-identity'
import {
  MAX_LEGACY_IMPORT_RECORD_BYTES,
  readLegacyImportTranscript
} from './journal-legacy-transcript-stream'
import { createNewestItemWindow } from './journal-newest-item-window'
import { replacementItem } from './journal-replacement-items'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from './journal-transcript-import-limits'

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
  const positions = new Map<string, number>()
  const queuedPositions = new Map<string, number>()
  const toolIds = new Set<string>()
  let hostTransforms = false
  let index = 0
  const framer = createTranscriptLineFramer((line) => {
    const content = line.endsWith('\r') ? line.slice(0, -1) : line
    if (!content) {
      return
    }
    const row = parseJsonObject(content)
    const position = index++
    authority?.observeRecord(row)
    if (!row) {
      return
    }
    if (row.type === 'host-row' && typeof row.rowUuid === 'string') {
      if (!positions.has(row.rowUuid)) {
        positions.set(row.rowUuid, position)
      }
      toolIds.add(row.rowUuid)
      hostTransforms = true
    }
    if (typeof row.uuid !== 'string') {
      return
    }
    if (typeof row.type === 'string' && GRAPH_TYPES.has(row.type)) {
      positions.set(row.uuid, position)
    }
    const attachment = asRecord(row.attachment)
    const queued =
      row.type === 'system' && row.subtype === 'voice_call_talk'
        ? asRecord(asRecord(row.fold)?.command)
        : attachment?.type === 'queued_command'
          ? attachment
          : undefined
    if (typeof queued?.source_uuid === 'string') {
      queuedPositions.set(queued.source_uuid, position)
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
  }, MAX_LEGACY_IMPORT_RECORD_BYTES)
  return {
    write: framer.write,
    async end() {
      framer.end()
      if (index > 0) {
        await authority?.validate()
      }
    },
    hostTools: () => (hostTransforms ? [...toolIds] : []),
    locate(message: ClaudeSelectedMessage) {
      return (
        positions.get(message.uuid) ??
        (message.queued ? queuedPositions.get(message.uuid) : undefined)
      )
    }
  }
}

const GRAPH_TYPES = new Set(['user', 'assistant', 'system', 'progress', 'attachment'])

export async function projectClaudeImport(
  filePath: string,
  sessionId: string,
  selection: readonly ClaudeSelectedMessage[],
  positions: readonly number[],
  normalize: (rank: number) => Record<string, unknown> | undefined
): Promise<JournalReplacementItem[]> {
  const byPosition = new Map<number, { rank: number; selected: ClaudeSelectedMessage }>()
  for (const [rank, selected] of selection.entries()) {
    const position = positions[rank]
    if (position === undefined) {
      throw new Error('The saved conversation has an unreadable selected message.')
    }
    byPosition.set(position, { rank, selected })
  }
  const window = createNewestItemWindow(MAX_LEGACY_IMPORT_RETAINED_BYTES)
  let index = 0
  let compaction: JournalReplacementItem | undefined
  await readLegacyImportTranscript({ filePath, codex: false }, (line, fallbackId) => {
    const position = index++
    const match = byPosition.get(position)
    if (!match) {
      return null
    }
    const row = parseJsonObject(line)
    if (!row) {
      return null
    }
    const { queued, uuid } = match.selected
    const normalized = normalize(match.rank)
    const record =
      queued && row.type === 'attachment' && asRecord(row.attachment)?.commandMode === 'prompt'
        ? {
            ...row,
            attachment: {
              ...asRecord(row.attachment),
              prompt: asRecord(normalized?.message)?.content
            }
          }
        : { ...row, ...normalized }
    const identity = claudeLegacyIdentity(
      row.type === 'host-row' ? { ...row, uuid } : row,
      position,
      'claude',
      sessionId
    )
    const message = decodeClaudeTranscriptRecord(record, fallbackId)
    if (message) {
      window.pushRanked(match.rank, replacementItem(message, identity, LEGACY_IMPORT_BLOCK_LIMITS))
    } else if (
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
    return null
  })
  const items = window.items()
  return items.length === 0 && compaction ? [compaction] : items
}
