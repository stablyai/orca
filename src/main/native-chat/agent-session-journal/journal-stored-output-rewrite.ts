import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_COMPRESSED_WIRE_VERSION, journalDomainItemWire } from './journal-domain-item-wire'
import {
  JOURNAL_MAINTENANCE_MAX_RECORD_BYTES,
  journalItemRetainedBytes,
  type JournalItemReplaceableBytes
} from './journal-item-record-bytes'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from './journal-tool-output-cap'
import {
  hydrateJournalItemOutput,
  journalStoredOutputMarker,
  MAX_STORED_TEXT_BYTES,
  storeJournalItemOutput
} from './journal-stored-output'

/** The last rowid examined; rows appended later are picked up, rows behind it are never rescanned. */
export const JOURNAL_STORED_OUTPUT_CURSOR = 'journal.stored-output.v2.cursor'

/** Hard per-row byte ceiling for both writer reads/decompressions and rewritten SQLite records. */
export const STORED_OUTPUT_WRITER_MAX_BYTES = JOURNAL_MAINTENANCE_MAX_RECORD_BYTES

export function hasStoredOutputWireCache(wireVersion: number | null): boolean {
  return (
    wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION ||
    wireVersion === JOURNAL_COMPRESSED_WIRE_VERSION
  )
}

export function isStoredOutputEligibleHeader(
  kind: unknown,
  wireVersion: number | null,
  inline: boolean,
  lifecycleState: unknown,
  payloadBytes: number,
  minInlineBytes = 0
): boolean {
  if (
    (kind !== 'tool-call' && kind !== 'diff') ||
    (!hasStoredOutputWireCache(wireVersion) && wireVersion !== null)
  ) {
    return false
  }
  if (!inline) {
    return true
  }
  return (
    lifecycleState !== 'running' &&
    payloadBytes >= minInlineBytes &&
    !(kind === 'diff' && payloadBytes > MAX_STORED_TEXT_BYTES * 2)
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

export type CappedStoredOutputColumns = {
  payloadJson: string
  wireVersion: number | null
  wireBytes: number | null
  wireJson: string | null
  wireBlob: Uint8Array | null
  detailJson: string | null
  outputBlob: Uint8Array | null
  updateWire: boolean
}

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

export function preparedStoredOutputRewriteBytes(
  sizes: JournalItemReplaceableBytes,
  prepared: Extract<JournalStoredOutputPreparedRow, { action: 'update' }>
): number {
  const curWire = hasStoredOutputWireCache(prepared.wireVersion)
  const retained = journalItemRetainedBytes(sizes, {
    wireColumns: prepared.updateWireColumns && curWire,
    outputBlob: prepared.updateWireColumns || prepared.outputBlob !== null,
    detail: prepared.updateWireColumns
  })
  return retained + preparedStoredOutputBytes(prepared)
}

export function buildCappedStoredOutputColumns(
  capped: AgentJournalRenderItem,
  wireVersion: number | null
): CappedStoredOutputColumns {
  const cappedPayload = JSON.stringify(capped)
  const stored = storeVerifiedOutput(capped)
  const wire = journalDomainItemWire(capped, cappedPayload)
  const updateWire = hasStoredOutputWireCache(wireVersion)
  return {
    payloadJson: stored ? stored.payload : cappedPayload,
    wireVersion: updateWire ? wire.wireVersion : wireVersion,
    wireBytes: updateWire
      ? stored
        ? (wire.wireBytes ?? Buffer.byteLength(cappedPayload, 'utf8'))
        : wire.wireBytes
      : null,
    wireJson: updateWire ? wire.wireJson : null,
    wireBlob: updateWire ? wire.wireBlob : null,
    detailJson: wire.detailJson,
    outputBlob: stored ? stored.blob : null,
    updateWire
  }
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

/** Strips legacy inline preview using verified hydrated text to populate missing `jsonBytes`. */
export function stripVerifiedStoredOutputPreview(
  item: AgentJournalRenderItem,
  hydrated: AgentJournalRenderItem
): AgentJournalRenderItem {
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return item
  }
  const text = storedOutputPayloadText(hydrated)
  const jsonBytes =
    info.marker.jsonBytes ??
    (text !== undefined ? Buffer.byteLength(JSON.stringify(text), 'utf8') : undefined)
  return stripStoredOutputPreview(item, jsonBytes)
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

export function buildPreparedStoredOutputUpdateColumns(
  prepared: Extract<JournalStoredOutputPreparedRow, { action: 'update' }>
): [string, string | number | Uint8Array | null][] {
  const curWire = hasStoredOutputWireCache(prepared.wireVersion)
  const cols: [string, string | number | Uint8Array | null][] = [
    ['payload_json', prepared.payloadJson]
  ]
  if (prepared.updateWireColumns) {
    if (curWire) {
      cols.push(
        ['wire_version', prepared.wireVersion],
        ['wire_bytes', prepared.wireBytes],
        ['wire_json', prepared.wireJson],
        ['wire_blob', prepared.wireBlob]
      )
    }
    cols.push(['detail_json', prepared.detailJson], ['output_blob', prepared.outputBlob])
  } else if (prepared.outputBlob !== null) {
    if (curWire) {
      cols.push(['wire_bytes', prepared.wireBytes])
    }
    cols.push(['output_blob', prepared.outputBlob])
  }
  return cols
}

export type StoredOutputStatementCache = Map<string, ReturnType<Database.Database['prepare']>>

export function cachedStoredOutputStmt(
  db: Database.Database,
  cache: StoredOutputStatementCache,
  sql: string
) {
  let prepared = cache.get(sql)
  if (!prepared) {
    prepared = db.prepare(sql)
    cache.set(sql, prepared)
  }
  return prepared
}

const UPDATE_CAPPED_WIRE_SQL =
  'UPDATE journal_items SET payload_json=?, wire_version=?, wire_bytes=?, wire_json=?, wire_blob=?, detail_json=?, output_blob=? WHERE rowid=?'
const UPDATE_CAPPED_NO_WIRE_SQL =
  'UPDATE journal_items SET payload_json=?, detail_json=?, output_blob=? WHERE rowid=?'

export function writeCappedStoredOutputRow(
  db: Database.Database,
  cache: StoredOutputStatementCache,
  rowid: number,
  wireVersion: number | null,
  capped: AgentJournalRenderItem,
  sizes: JournalItemReplaceableBytes
): boolean {
  const next = buildCappedStoredOutputColumns(capped, wireVersion)
  const retained = journalItemRetainedBytes(sizes, {
    wireColumns: next.updateWire,
    outputBlob: true,
    detail: true
  })
  if (retained + preparedStoredOutputBytes(next) > STORED_OUTPUT_WRITER_MAX_BYTES) {
    return false
  }
  if (next.updateWire) {
    cachedStoredOutputStmt(db, cache, UPDATE_CAPPED_WIRE_SQL).run(
      next.payloadJson,
      next.wireVersion,
      next.wireBytes,
      next.wireJson,
      next.wireBlob,
      next.detailJson,
      next.outputBlob,
      rowid
    )
    return true
  }
  cachedStoredOutputStmt(db, cache, UPDATE_CAPPED_NO_WIRE_SQL).run(
    next.payloadJson,
    next.detailJson,
    next.outputBlob,
    rowid
  )
  return true
}

export function saveStoredOutputCursor(db: Database.Database, cursor: number): void {
  db.prepare(`INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(
    JOURNAL_STORED_OUTPUT_CURSOR,
    String(cursor)
  )
}
