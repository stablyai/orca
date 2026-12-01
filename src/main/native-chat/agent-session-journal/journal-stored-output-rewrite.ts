import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from './journal-domain-item-wire'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from './journal-tool-output-cap'
import {
  hydrateJournalItemOutput,
  journalStoredOutputMarker,
  storeJournalItemOutput
} from './journal-stored-output'

/** The last rowid examined; rows appended later are picked up, rows behind it are never rescanned. */
export const JOURNAL_STORED_OUTPUT_CURSOR = 'journal.stored-output.v2.cursor'

/** Hard per-slice byte ceiling for both writer reads/decompressions and reader-prepared commits. */
export const STORED_OUTPUT_WRITER_MAX_BYTES = 512 * 1024

export function hasStoredOutputWireCache(wireVersion: number | null): boolean {
  return (
    wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION ||
    wireVersion === JOURNAL_COMPRESSED_WIRE_VERSION
  )
}

export type StoredOutputRowIdentity = {
  rowid: number
  sessionId: string
  epoch: string
  itemId: string
  revision: number
}

export type JournalStoredOutputPreparedRow =
  | { kind: 'stored-output-prepared'; rowid: number; action: 'skip' }
  | (StoredOutputRowIdentity & {
      kind: 'stored-output-prepared'
      action: 'update'
      payloadJson: string
      wireVersion: number | null
      wireBytes: number | null
      wireJson: string | null
      wireBlob: Uint8Array | null
      detailJson: string | null
      outputBlob: Uint8Array | null
      updateWireColumns: boolean
    })

export function preparedStoredOutputBytes(prepared: {
  payloadJson: string
  wireJson: string | null
  wireBlob: Uint8Array | null
  detailJson: string | null
  outputBlob: Uint8Array | null
}): number {
  return (
    Buffer.byteLength(prepared.payloadJson, 'utf8') +
    (prepared.wireJson ? Buffer.byteLength(prepared.wireJson, 'utf8') : 0) +
    (prepared.wireBlob?.byteLength ?? 0) +
    (prepared.detailJson ? Buffer.byteLength(prepared.detailJson, 'utf8') : 0) +
    (prepared.outputBlob?.byteLength ?? 0)
  )
}

export function storedOutputPayloadText(item: AgentJournalRenderItem): string | undefined {
  return item.body.kind === 'tool-call'
    ? item.body.output?.head
    : item.body.kind === 'diff'
      ? item.body.patch.head
      : undefined
}

export function stripStoredOutputPreview(
  item: AgentJournalRenderItem,
  jsonBytes?: number
): AgentJournalRenderItem {
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return item
  }
  const nextJsonBytes = info.marker.jsonBytes ?? jsonBytes
  if (info.payload.head === '' && nextJsonBytes === info.marker.jsonBytes) {
    return item
  }
  const stored = {
    head: '',
    byteLength: info.payload.byteLength,
    digest: info.payload.digest,
    truncated: true,
    stored: {
      truncated: info.marker.truncated,
      ...(nextJsonBytes !== undefined ? { jsonBytes: nextJsonBytes } : {})
    }
  }
  return item.body.kind === 'tool-call'
    ? { ...item, body: { ...item.body, output: stored } }
    : item.body.kind === 'diff'
      ? { ...item, body: { ...item.body, patch: stored } }
      : item
}

export function storeVerifiedOutput(
  item: AgentJournalRenderItem
): { payload: string; blob: Buffer } | null {
  const stored = storeJournalItemOutput(item)
  if (!stored) {
    return null
  }
  const payload = JSON.stringify(stored.item)
  const restored = hydrateJournalItemOutput(JSON.parse(payload), stored.blob)
  if (storedOutputPayloadText(restored) !== storedOutputPayloadText(item)) {
    throw new Error('stored tool output did not read back as written')
  }
  return { payload, blob: stored.blob }
}

export function storedOutputMayExceedCap(item: AgentJournalRenderItem): boolean {
  const info = journalStoredOutputMarker(item)
  if (!info || item.body.kind !== 'tool-call' || item.body.state === 'running') {
    return false
  }
  return info.marker.jsonBytes !== undefined
    ? info.marker.jsonBytes - 2 > JOURNAL_TOOL_OUTPUT_CAP_BYTES
    : info.marker.truncated || info.payload.byteLength > JOURNAL_TOOL_OUTPUT_CAP_BYTES
}

export function saveStoredOutputCursor(db: Database.Database, cursor: number): void {
  db.prepare(`INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(
    JOURNAL_STORED_OUTPUT_CURSOR,
    String(cursor)
  )
}
