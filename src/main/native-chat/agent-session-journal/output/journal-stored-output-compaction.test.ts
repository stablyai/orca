import { zstdDecompressSync } from 'node:zlib'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from '../database/journal-domain-migrations'
import { runJournalTransaction } from '../database/journal-database'
import { journalDomainItemWire } from '../items/journal-domain-item-wire'
import {
  compactJournalStoredOutputPage,
  JOURNAL_STORED_OUTPUT_CURSOR
} from './journal-stored-output-compaction'
import {
  commitPreparedStoredOutputRow,
  prepareOversizedStoredOutputRow
} from './journal-stored-output-oversized'
import { hydrateJournalItemOutput, storeJournalItemOutput } from './journal-stored-output'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from './journal-tool-output-cap'

const TARGET = { sessionId: 'chat', epoch: 'epoch' }
const PREFIX = [TARGET.sessionId, TARGET.epoch] as const
const databases: Database.Database[] = []

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function openDb(): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('chat','workspace','epoch',1000,1)`
  ).run()
  return db
}

function makeToolItem(
  itemId: string,
  sequence: number,
  head: string,
  state: 'running' | 'completed' | 'failed' = 'completed'
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: itemId,
      input: { command: `run ${itemId}` },
      state,
      output: {
        head,
        byteLength: Buffer.byteLength(head, 'utf8'),
        digest: `digest-${itemId}`,
        truncated: state === 'running'
      }
    }
  }
}

function makeDiffItem(itemId: string, sequence: number, patch: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'diff',
      path: 'file.ts',
      patch: {
        head: patch,
        byteLength: Buffer.byteLength(patch, 'utf8'),
        digest: `digest-${itemId}`,
        truncated: false
      }
    }
  }
}

/** Matches v1.4.265's hydrateJournalItemOutput: ignores payload.head and extra marker fields. */
function hydrateV14265Shape<T extends AgentJournalRenderItem>(
  item: T,
  blob: Uint8Array | null | undefined
): T {
  const payload =
    item.body.kind === 'tool-call'
      ? item.body.output
      : item.body.kind === 'diff'
        ? item.body.patch
        : undefined
  const stored: unknown = payload && 'stored' in payload ? payload.stored : undefined
  if (
    !payload ||
    typeof stored !== 'object' ||
    stored === null ||
    !('truncated' in stored) ||
    typeof stored.truncated !== 'boolean'
  ) {
    return item
  }
  if (!blob || blob.length < 2 || blob[0] !== 1) {
    return item
  }
  const json = zstdDecompressSync(blob.subarray(1), {
    maxOutputLength: payload.byteLength * 6 + 64
  })
  const text: unknown = JSON.parse(json.toString('utf8'))
  if (
    typeof text !== 'string' ||
    (!stored.truncated && Buffer.byteLength(text, 'utf8') !== payload.byteLength)
  ) {
    return item
  }
  const restored = {
    head: text,
    byteLength: payload.byteLength,
    digest: payload.digest,
    truncated: stored.truncated
  }
  const body =
    item.body.kind === 'tool-call'
      ? { ...item.body, output: restored }
      : item.body.kind === 'diff'
        ? { ...item.body, patch: restored }
        : item.body
  return { ...item, body }
}

function insertRawRow(
  db: Database.Database,
  item: AgentJournalRenderItem,
  options: {
    ordinal: number
    payloadJson?: string
    blob?: Buffer | null
    wireVersion?: number | null
    wireBytes?: number | null
    wireJson?: string | null
    wireBlob?: Buffer | null
    detailJson?: string | null
  }
): void {
  const payload = options.payloadJson ?? JSON.stringify(item)
  const wire =
    options.wireVersion === null
      ? { wireVersion: null, wireBytes: null, wireJson: null, wireBlob: null, detailJson: null }
      : journalDomainItemWire(item, payload)
  const lifecycle = item.body.kind === 'tool-call' ? item.body.state : null
  db.prepare(
    `INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      hidden, kind, lifecycle_state, wire_version, wire_bytes, wire_json, wire_blob, detail_json,
      payload_json, output_blob
    ) VALUES(?, ?, ?, ?, ?, ?, 0, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    TARGET.sessionId,
    TARGET.epoch,
    item.itemId,
    options.ordinal,
    item.revision,
    item.sequence,
    item.body.kind,
    lifecycle,
    options.wireVersion === undefined ? wire.wireVersion : options.wireVersion,
    options.wireBytes === undefined ? wire.wireBytes : options.wireBytes,
    options.wireJson === undefined ? wire.wireJson : options.wireJson,
    options.wireBlob === undefined ? wire.wireBlob : options.wireBlob,
    options.detailJson === undefined ? wire.detailJson : options.detailJson,
    payload,
    options.blob ?? null
  )
}

function legacyStoredRow(item: AgentJournalRenderItem, text: string) {
  const stored = storeJournalItemOutput(item)!
  const legacyItem: AgentJournalRenderItem = JSON.parse(JSON.stringify(stored.item))
  const preview = `${text.slice(0, 512)}\n…\n${text.slice(-512)}`
  if (legacyItem.body.kind === 'tool-call' && legacyItem.body.output) {
    legacyItem.body.output.head = preview
  } else if (legacyItem.body.kind === 'diff') {
    legacyItem.body.patch.head = preview
  }
  return { payloadJson: JSON.stringify(legacyItem), blob: stored.blob, preview }
}

function expectBlob(value: unknown): Uint8Array {
  expect(value).toBeInstanceOf(Uint8Array)
  if (!(value instanceof Uint8Array)) {
    throw new Error('expected Uint8Array output_blob')
  }
  return value
}

function readRow(db: Database.Database, itemId: string) {
  return db
    .prepare(
      'SELECT payload_json, output_blob, wire_version, wire_bytes, wire_json, wire_blob, detail_json FROM journal_items WHERE item_id=?'
    )
    .get(itemId)!
}

function drainCompaction(db: Database.Database): number {
  let slices = 0
  for (;;) {
    const result = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
    slices++
    if (result.oversizedRowId !== undefined) {
      const prepared = prepareOversizedStoredOutputRow(db, result.oversizedRowId)
      runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
      slices++
      continue
    }
    if (!result.more) {
      return slices
    }
    if (slices > 200) {
      throw new Error('compaction did not terminate')
    }
  }
}

it('preserves historical output and removes only verified duplicate previews, including across downgrade', () => {
  const db = openDb()
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(JOURNAL_DOMAIN_SCHEMA_VERSION)
  expect(JOURNAL_DOMAIN_SCHEMA_VERSION).toBe(2)

  // 1. Legacy output_blob tool-call <= 64 KiB with 512+512 inline preview.
  const underCapText = 'tool line output\n'.repeat(1_500)
  const underCap = makeToolItem('under-cap', 1, underCapText)
  const underCapLegacy = legacyStoredRow(underCap, underCapText)
  insertRawRow(db, underCap, {
    ordinal: 1,
    payloadJson: underCapLegacy.payloadJson,
    blob: underCapLegacy.blob,
    wireBytes: Buffer.byteLength(JSON.stringify(underCap), 'utf8')
  })

  // 2. Legacy output_blob diff > 64 KiB (diffs are NOT capped to 64 KiB, only preview-stripped).
  const largeDiffText = '+added line of unified diff\n'.repeat(3_500)
  const largeDiff = makeDiffItem('large-diff', 2, largeDiffText)
  const largeDiffLegacy = legacyStoredRow(largeDiff, largeDiffText)
  insertRawRow(db, largeDiff, {
    ordinal: 2,
    payloadJson: largeDiffLegacy.payloadJson,
    blob: largeDiffLegacy.blob,
    wireBytes: Buffer.byteLength(JSON.stringify(largeDiff), 'utf8')
  })

  // 3. Inline 512..1536 B tool-call (previously skipped by the 1,536-char threshold).
  const mediumText = 'medium tool output line\n'.repeat(40)
  expect(mediumText.length).toBeGreaterThanOrEqual(512)
  expect(mediumText.length).toBeLessThan(1_536)
  const mediumInline = makeToolItem('medium-inline', 3, mediumText)
  insertRawRow(db, mediumInline, { ordinal: 3 })

  // 4. Existing output_blob finished tool-call > 64 KiB and an inline copy above the same threshold.
  const overCapText = `START-BLOB\n${'uncapped legacy tool output line\n'.repeat(5_000)}END-BLOB`
  const overCap = makeToolItem('over-cap-blob', 4, overCapText)
  const overCapLegacy = legacyStoredRow(overCap, overCapText)
  insertRawRow(db, overCap, {
    ordinal: 4,
    payloadJson: overCapLegacy.payloadJson,
    blob: overCapLegacy.blob,
    wireBytes: Buffer.byteLength(JSON.stringify(overCap), 'utf8')
  })

  const overCapInline = makeToolItem('over-cap-inline', 12, overCapText)
  insertRawRow(db, overCapInline, { ordinal: 12 })

  // 5. Existing inline > 2 MiB failed Codex-style tool-call with stale 4 MiB detail_json.
  const hugeText = `START-HUGE\n${'failed shell stdout line\n'.repeat(100_000)}END-HUGE`
  expect(Buffer.byteLength(hugeText, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)
  const hugeInline = makeToolItem('huge-inline', 5, hugeText, 'failed')
  insertRawRow(db, hugeInline, {
    ordinal: 5,
    detailJson: JSON.stringify({ ...hugeInline, shortened: true })
  })

  // 6. Stored tool-call <= 64 KiB UTF-8 whose JSON escapes push jsonBytes > 64 KiB + 2.
  const escapedText = '\u0001'.repeat(15_000)
  expect(Buffer.byteLength(escapedText, 'utf8')).toBeLessThan(JOURNAL_TOOL_OUTPUT_CAP_BYTES)
  expect(Buffer.byteLength(JSON.stringify(escapedText), 'utf8')).toBeGreaterThan(
    JOURNAL_TOOL_OUTPUT_CAP_BYTES + 2
  )
  const escapedTool = makeToolItem('escaped-under-cap', 6, escapedText)
  const escapedLegacy = legacyStoredRow(escapedTool, escapedText)
  insertRawRow(db, escapedTool, {
    ordinal: 6,
    payloadJson: escapedLegacy.payloadJson,
    blob: escapedLegacy.blob,
    wireBytes: Buffer.byteLength(JSON.stringify(escapedTool), 'utf8')
  })

  // 7. Running tool-call (must stay inline and untouched).
  const runningTool = makeToolItem('running-tool', 7, 'running line\n'.repeat(200), 'running')
  insertRawRow(db, runningTool, { ordinal: 7 })

  // 8. Corrupt output_blob rows: >64 KiB tool, <=64 KiB tool, and diff must ALL keep fallback previews.
  const corruptText = 'corrupt fallback output\n'.repeat(3_500)
  const corruptTool = makeToolItem('corrupt-blob', 8, corruptText)
  const corruptLegacy = legacyStoredRow(corruptTool, corruptText)
  insertRawRow(db, corruptTool, {
    ordinal: 8,
    payloadJson: corruptLegacy.payloadJson,
    blob: Buffer.from([1, 0, 0, 0]),
    wireBytes: Buffer.byteLength(JSON.stringify(corruptTool), 'utf8')
  })

  const smallCorruptText = 'small corrupt output\n'.repeat(200)
  const smallCorruptTool = makeToolItem('corrupt-small-blob', 9, smallCorruptText)
  const smallCorruptLegacy = legacyStoredRow(smallCorruptTool, smallCorruptText)
  insertRawRow(db, smallCorruptTool, {
    ordinal: 9,
    payloadJson: smallCorruptLegacy.payloadJson,
    blob: Buffer.from([1, 0, 0, 0]),
    wireBytes: Buffer.byteLength(JSON.stringify(smallCorruptTool), 'utf8')
  })

  const corruptDiffText = '+corrupt diff line\n'.repeat(200)
  const corruptDiff = makeDiffItem('corrupt-diff-blob', 10, corruptDiffText)
  const corruptDiffLegacy = legacyStoredRow(corruptDiff, corruptDiffText)
  insertRawRow(db, corruptDiff, {
    ordinal: 10,
    payloadJson: corruptDiffLegacy.payloadJson,
    blob: Buffer.from([1, 0, 0, 0]),
    wireBytes: Buffer.byteLength(JSON.stringify(corruptDiff), 'utf8')
  })

  // 9. Inline tool-call with wire_version = NULL (must compact without reintroducing wire_version/wire_bytes).
  const nullWireTool = makeToolItem('null-wire', 11, 'null wire output\n'.repeat(200))
  insertRawRow(db, nullWireTool, { ordinal: 11, wireVersion: null })

  // Snapshot hydrated output before compaction for parity checks.
  const beforeUnderCap = structuredClone(
    readJournalStoredItem(
      db,
      PREFIX,
      readRow(db, 'under-cap').payload_json,
      readRow(db, 'under-cap').output_blob
    )
  )
  const beforeDiff = structuredClone(
    readJournalStoredItem(
      db,
      PREFIX,
      readRow(db, 'large-diff').payload_json,
      readRow(db, 'large-diff').output_blob
    )
  )
  const beforeMedium = structuredClone(
    readJournalStoredItem(db, PREFIX, readRow(db, 'medium-inline').payload_json)
  )
  const beforeEscaped = structuredClone(
    readJournalStoredItem(
      db,
      PREFIX,
      readRow(db, 'escaped-under-cap').payload_json,
      readRow(db, 'escaped-under-cap').output_blob
    )
  )

  drainCompaction(db)

  // Schema stays at 2.
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(2)

  // Check parity for under-cap, large-diff, medium-inline, escaped-under-cap, and v1.4.265 hydration.
  for (const [id, expected] of [
    ['under-cap', beforeUnderCap],
    ['large-diff', beforeDiff],
    ['medium-inline', beforeMedium],
    ['escaped-under-cap', beforeEscaped],
    ['over-cap-blob', overCap],
    ['over-cap-inline', overCapInline]
  ] as const) {
    const row = readRow(db, id)
    const blob = expectBlob(row.output_blob)
    const raw: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
    const storedHead =
      raw.body.kind === 'tool-call'
        ? raw.body.output?.head
        : raw.body.kind === 'diff'
          ? raw.body.patch.head
          : null
    expect(storedHead).toBe('')
    expect(hydrateJournalItemOutput(raw, blob)).toEqual(expected)
    expect(hydrateV14265Shape(raw, blob)).toEqual(expected)
  }

  expect(Buffer.from(expectBlob(readRow(db, 'over-cap-blob').output_blob))).toEqual(
    overCapLegacy.blob
  )

  // Outputs above the compression ceiling stay inline.
  const hugeAfter = readRow(db, 'huge-inline')
  expect(hugeAfter.output_blob).toBeNull()
  expect(hugeAfter.payload_json).toBe(JSON.stringify(hugeInline))
  expect(hugeAfter.detail_json).toBe(JSON.stringify({ ...hugeInline, shortened: true }))

  // Check running row stayed inline and untouched.
  const runningAfter = readRow(db, 'running-tool')
  expect(runningAfter.output_blob).toBeNull()
  expect(JSON.parse(String(runningAfter.payload_json))).toEqual(runningTool)

  // Check corrupt blobs (>64 KiB tool, <=64 KiB tool, and diff) ALL kept their fallback previews intact.
  const corruptAfter = readRow(db, 'corrupt-blob')
  const corruptRaw: AgentJournalRenderItem = JSON.parse(String(corruptAfter.payload_json))
  expect(corruptRaw.body.kind === 'tool-call' && corruptRaw.body.output?.head).toBe(
    corruptLegacy.preview
  )
  const smallCorruptAfter = readRow(db, 'corrupt-small-blob')
  const smallCorruptRaw: AgentJournalRenderItem = JSON.parse(String(smallCorruptAfter.payload_json))
  expect(smallCorruptRaw.body.kind === 'tool-call' && smallCorruptRaw.body.output?.head).toBe(
    smallCorruptLegacy.preview
  )
  const corruptDiffAfter = readRow(db, 'corrupt-diff-blob')
  const corruptDiffRaw: AgentJournalRenderItem = JSON.parse(String(corruptDiffAfter.payload_json))
  expect(corruptDiffRaw.body.kind === 'diff' && corruptDiffRaw.body.patch.head).toBe(
    corruptDiffLegacy.preview
  )

  // Check wire_version = NULL stayed NULL while compressing output.
  const nullWireAfter = readRow(db, 'null-wire')
  const nullWireBlob = expectBlob(nullWireAfter.output_blob)
  expect(nullWireAfter.wire_version).toBeNull()
  expect(nullWireAfter.wire_bytes).toBeNull()
  expect(nullWireAfter.wire_json).toBeNull()
  expect(hydrateV14265Shape(JSON.parse(String(nullWireAfter.payload_json)), nullWireBlob)).toEqual(
    nullWireTool
  )
})

it('advances compaction past intact 17 MiB inline output and guards prepared commits by revision', () => {
  const db = openDb()
  const hugeText = `EDGE-START-😀-${'x'.repeat(17 * 1024 * 1024)}-😀-EDGE-END`
  const hugeItem = makeToolItem('huge-17m', 1, hugeText, 'failed')
  insertRawRow(db, hugeItem, { ordinal: 1 })
  const rowid = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('huge-17m')!.rowid
  )

  // Writer slice must hand off without loading the 17 MiB row or advancing cursor past it.
  const first = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
  expect(first).toEqual({
    kind: 'stored-output-compaction',
    more: true,
    oversizedRowId: rowid
  })
  const cursorBeforeCommit = Number(
    db
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get(JOURNAL_STORED_OUTPUT_CURSOR)!.value
  )
  expect(cursorBeforeCommit).toBeLessThan(rowid)

  const prepared = prepareOversizedStoredOutputRow(db, rowid)
  expect(prepared).toEqual({ kind: 'stored-output-prepared', rowid, action: 'skip' })
  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
  const afterHuge = readRow(db, hugeItem.itemId)
  expect(afterHuge.output_blob).toBeNull()
  expect(afterHuge.payload_json).toBe(JSON.stringify(hugeItem))
  expect(compactJournalStoredOutputPage(db, true)).toEqual({
    kind: 'stored-output-compaction',
    more: false
  })

  // Simulate a concurrent revision bump on another row: stale prepared commit must not clobber it.
  const concurrentItem = makeToolItem('concurrent-1m', 2, 'y'.repeat(1024 * 1024), 'failed')
  insertRawRow(db, concurrentItem, { ordinal: 2 })
  const concurrentRowId = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get(concurrentItem.itemId)!.rowid
  )
  const stalePrepared = prepareOversizedStoredOutputRow(db, concurrentRowId)
  expect(stalePrepared.action).toBe('update')
  db.prepare('UPDATE journal_items SET revision=revision+1 WHERE rowid=?').run(concurrentRowId)

  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, stalePrepared, true))
  const afterConcurrent = readRow(db, concurrentItem.itemId)
  expect(afterConcurrent.output_blob).toBeNull()
  expect(afterConcurrent.payload_json).toBe(JSON.stringify(concurrentItem))
})

it('does not overwrite a replacement item that reuses the same rowid and revision between prepare and commit', () => {
  const db = openDb()
  const oldItem = makeToolItem('old-item', 1, 'OLD'.repeat(250_000), 'failed')
  insertRawRow(db, oldItem, { ordinal: 1 })
  const oldRowId = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('old-item')!.rowid
  )

  const prepared = prepareOversizedStoredOutputRow(db, oldRowId)
  expect(prepared.action).toBe('update')

  // Delete old-item and insert a new rev-1 item that reuses oldRowId.
  db.prepare('DELETE FROM journal_items WHERE rowid=?').run(oldRowId)
  const newItem = makeToolItem('new-item', 2, 'fresh output from new item', 'completed')
  insertRawRow(db, newItem, { ordinal: 2 })
  const newRowId = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('new-item')!.rowid
  )
  expect(newRowId).toBe(oldRowId)

  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
  const after = readRow(db, 'new-item')
  expect(after.output_blob).toBeNull()
  expect(JSON.parse(String(after.payload_json))).toEqual(newItem)
})
