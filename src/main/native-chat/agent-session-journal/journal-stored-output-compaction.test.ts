import { zstdDecompressSync } from 'node:zlib'
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './database/journal-domain-migrations'
import { runJournalTransaction } from './database/journal-database'
import { insertJournalDomainItemRows } from './journal-domain-import-rows'
import { JOURNAL_COMPRESSED_WIRE_VERSION, journalDomainItemWire } from './journal-domain-item-wire'
import {
  preparedStoredOutputBytes,
  STORED_OUTPUT_WRITER_MAX_BYTES
} from './journal-stored-output-rewrite'
import {
  compactJournalStoredOutputPage,
  JOURNAL_STORED_OUTPUT_CURSOR
} from './journal-stored-output-compaction'
import {
  commitPreparedStoredOutputRow,
  prepareOversizedStoredOutputRow
} from './journal-stored-output-oversized'
import {
  hydrateJournalItemOutput,
  storeJournalItemOutput,
  settleJournalLazyOutputs
} from './journal-stored-output'
import { readJournalStoredItem } from './journal-stored-output-rows'
import {
  readJournalDomainClientForms,
  readJournalDomainItemDetail
} from './journal-domain-item-presentation'
import { capJournalToolOutput, JOURNAL_TOOL_OUTPUT_CAP_BYTES } from './journal-tool-output-cap'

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

it('strips duplicate previews, preserves hydrated parity including v1.4.265, and retroactively caps >64 KiB & >2 MiB rows', () => {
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

  // 4. Existing output_blob finished tool-call > 64 KiB (must be retroactively capped to 64 KiB).
  const overCapText = `START-BLOB\n${'uncapped legacy tool output line\n'.repeat(5_000)}END-BLOB`
  const overCap = makeToolItem('over-cap-blob', 4, overCapText)
  const overCapLegacy = legacyStoredRow(overCap, overCapText)
  insertRawRow(db, overCap, {
    ordinal: 4,
    payloadJson: overCapLegacy.payloadJson,
    blob: overCapLegacy.blob,
    wireBytes: Buffer.byteLength(JSON.stringify(overCap), 'utf8')
  })

  // 5. Existing inline > 2 MiB failed Codex-style tool-call with stale 4 MiB detail_json.
  const hugeText = `START-HUGE\n${'failed shell stdout line\n'.repeat(100_000)}END-HUGE`
  expect(Buffer.byteLength(hugeText, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)
  const hugeInline = makeToolItem('huge-inline', 5, hugeText, 'failed')
  insertRawRow(db, hugeInline, {
    ordinal: 5,
    detailJson: JSON.stringify({ ...hugeInline, shortened: true })
  })

  // 6. Stored tool-call <= 64 KiB UTF-8 whose JSON escapes push jsonBytes > 64 KiB + 2 (must NOT be capped).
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
    ['escaped-under-cap', beforeEscaped]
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

  // Check retroactively capped output_blob row > 64 KiB.
  const expectedOverCap = capJournalToolOutput(overCap, undefined)
  const overCapAfter = readRow(db, 'over-cap-blob')
  const overCapBlob = expectBlob(overCapAfter.output_blob)
  const overCapRaw: AgentJournalRenderItem = JSON.parse(String(overCapAfter.payload_json))
  expect(overCapRaw.body.kind === 'tool-call' && overCapRaw.body.output?.head).toBe('')
  expect(hydrateJournalItemOutput(overCapRaw, overCapBlob)).toEqual(expectedOverCap)
  expect(hydrateV14265Shape(overCapRaw, overCapBlob)).toEqual(expectedOverCap)

  // Check capped & compressed > 2 MiB inline row (plus detail_json cleared!).
  const expectedHuge = capJournalToolOutput(hugeInline, undefined)
  const hugeAfter = readRow(db, 'huge-inline')
  const hugeBlob = expectBlob(hugeAfter.output_blob)
  const hugeRaw: AgentJournalRenderItem = JSON.parse(String(hugeAfter.payload_json))
  expect(hugeAfter.detail_json).toBeNull()
  expect(hugeRaw.body.kind === 'tool-call' && hugeRaw.body.output?.head).toBe('')
  expect(hydrateJournalItemOutput(hugeRaw, hugeBlob)).toEqual(expectedHuge)
  expect(hydrateV14265Shape(hugeRaw, hugeBlob)).toEqual(expectedHuge)
  const hugeDetail = readJournalDomainItemDetail(db, TARGET, 'huge-inline')
  settleJournalLazyOutputs(hugeDetail)
  expect(hugeDetail).toEqual(expectedHuge)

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

it('resumes monotonically across bounded slices and is idempotent once caught up', () => {
  const db = openDb()
  const total = 80
  const text = 'resumable tool output line\n'.repeat(120)
  runJournalTransaction(db, () => {
    for (let i = 1; i <= total; i++) {
      const item = makeToolItem(`tool-${i}`, i, `${text}${i}`)
      const legacy = legacyStoredRow(item, `${text}${i}`)
      insertRawRow(db, item, {
        ordinal: i,
        payloadJson: legacy.payloadJson,
        blob: legacy.blob,
        wireVersion: AGENT_SESSION_ITEM_WIRE_VERSION,
        wireBytes: Buffer.byteLength(JSON.stringify(item), 'utf8')
      })
    }
  })

  const cursors: number[] = []
  let more = true
  while (more) {
    const res = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
    const saved = db
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get(JOURNAL_STORED_OUTPUT_CURSOR)!
    cursors.push(Number(saved.value))
    more = res.more
  }

  // 80 rows at PAGE_ROWS=32 must take at least 3 slices and advance monotonically.
  expect(cursors.length).toBeGreaterThanOrEqual(3)
  for (let i = 1; i < cursors.length; i++) {
    expect(cursors[i]!).toBeGreaterThanOrEqual(cursors[i - 1]!)
  }
  expect(cursors.at(-1)).toBe(total)

  // Every row has head: '' and hydrates identically.
  const remainingPreviews = db
    .prepare(
      `SELECT COUNT(*) AS count FROM journal_items
       WHERE length(json_extract(payload_json, '$.body.output.head')) > 0`
    )
    .get()!
  expect(Number(remainingPreviews.count)).toBe(0)

  // Rerunning after reaching the end reports more: false and changes zero rows.
  const after = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
  expect(after).toEqual({ kind: 'stored-output-compaction', more: false })
})

it('caps finished tool-call outputs before storing during row import', () => {
  const db = openDb()
  const oversized = `IMPORT-START\n${'imported tool output line\n'.repeat(5_000)}IMPORT-END`
  const item = makeToolItem('imported-oversized', 1, oversized)
  runJournalTransaction(db, () => {
    insertJournalDomainItemRows(db, TARGET, [
      {
        ordinal: 1,
        ownerFence: 1,
        executionOwner: null,
        hidden: false,
        item,
        turnItemId: null,
        originalStopNoteJson: null,
        queueCommandTurn: false,
        queueFailedOutcome: false,
        queueFailedAt: 0,
        queueFailureWitnessedThrough: 0,
        queueFailureReportTurnItemId: null
      }
    ])
  })

  const row = readRow(db, 'imported-oversized')
  const blob = expectBlob(row.output_blob)
  const raw: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
  expect(raw.body.kind === 'tool-call' && raw.body.output?.head).toBe('')
  const hydrated = hydrateJournalItemOutput(raw, blob)
  expect(hydrated).toEqual(capJournalToolOutput(item, undefined))
  expect(hydrateV14265Shape(raw, blob)).toEqual(capJournalToolOutput(item, undefined))
})

it('hands oversized >512 KiB rows off the writer, slices >16 MiB rows in SQLite, and guards commits by revision', () => {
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

  // Reader prepares the capped + compressed row via bounded SQLite edge slices.
  const prepared = prepareOversizedStoredOutputRow(db, rowid)
  expect(prepared.action).toBe('update')

  // Simulate a concurrent revision bump on another row: stale prepared commit must not clobber it.
  const concurrentItem = makeToolItem('concurrent-2m', 2, 'y'.repeat(2_500_000), 'failed')
  insertRawRow(db, concurrentItem, { ordinal: 2 })
  const concurrentRowId = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('concurrent-2m')!.rowid
  )
  const stalePrepared = prepareOversizedStoredOutputRow(db, concurrentRowId)
  expect(stalePrepared.action).toBe('update')
  db.prepare('UPDATE journal_items SET revision=revision+1 WHERE rowid=?').run(concurrentRowId)

  // Commit the 17 MiB row and verify exact capJournalToolOutput parity.
  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
  const afterHuge = readRow(db, 'huge-17m')
  const afterHugeBlob = expectBlob(afterHuge.output_blob)
  const afterHugeRaw: AgentJournalRenderItem = JSON.parse(String(afterHuge.payload_json))
  expect(afterHugeRaw.body.kind === 'tool-call' && afterHugeRaw.body.output?.head).toBe('')
  expect(hydrateJournalItemOutput(afterHugeRaw, afterHugeBlob)).toEqual(
    capJournalToolOutput(hugeItem, undefined)
  )

  // Stale commit on concurrent-2m must leave the newer revision untouched while advancing cursor.
  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, stalePrepared, true))
  const afterConcurrent = readRow(db, 'concurrent-2m')
  expect(afterConcurrent.output_blob).toBeNull()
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

it('skips oversized prepared commits whose remaining payload+wire+blob exceeds 512 KiB', () => {
  const db = openDb()
  const hugeInput = 'i'.repeat(600 * 1024)
  // Both <= 16 MiB and > 16 MiB paths must skip when tool input alone exceeds the 512 KiB commit cap.
  const mediumHugeInput: AgentJournalRenderItem = {
    itemId: 'huge-input-2m',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'huge-input-2m',
      input: { blob: hugeInput },
      state: 'failed',
      output: {
        head: 'o'.repeat(2 * 1024 * 1024),
        byteLength: 2 * 1024 * 1024,
        digest: 'd-hi-2m',
        truncated: false
      }
    }
  }
  const giantHugeInput: AgentJournalRenderItem = {
    itemId: 'huge-input-17m',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'huge-input-17m',
      input: { blob: hugeInput },
      state: 'failed',
      output: {
        head: 'o'.repeat(17 * 1024 * 1024),
        byteLength: 17 * 1024 * 1024,
        digest: 'd-hi-17m',
        truncated: false
      }
    }
  }
  insertRawRow(db, mediumHugeInput, { ordinal: 1 })
  insertRawRow(db, giantHugeInput, { ordinal: 2 })

  for (const id of ['huge-input-2m', 'huge-input-17m']) {
    const rowid = Number(
      db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get(id)!.rowid
    )
    const prepared = prepareOversizedStoredOutputRow(db, rowid)
    expect(prepared).toEqual({ kind: 'stored-output-prepared', rowid, action: 'skip' })
  }
})

it('round-trips a recapped compressible tool call through wire_blob instead of wire_version=1 with NULL wire_json', () => {
  const db = openDb()
  const rawOutput = `RECAPPED-START\n${'compressible tool output line\n'.repeat(4_000)}RECAPPED-END`
  const legacyTool = makeToolItem('recap-wire-blob', 1, rawOutput)
  const legacy = legacyStoredRow(legacyTool, rawOutput)
  // Seed as an older wire_version=1 row with wire_json (pre-#54037 format).
  insertRawRow(db, legacyTool, {
    ordinal: 1,
    payloadJson: legacy.payloadJson,
    blob: legacy.blob,
    wireVersion: AGENT_SESSION_ITEM_WIRE_VERSION,
    wireBytes: 2_000,
    wireJson: JSON.stringify(legacyTool),
    wireBlob: null
  })

  drainCompaction(db)

  const row = readRow(db, 'recap-wire-blob')
  expect(row.wire_version).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
  expect(row.wire_json).toBeNull()
  expectBlob(row.wire_blob)
  expect(Number(row.wire_bytes)).toBeGreaterThan(0)
  expectBlob(row.output_blob)

  const hydrated = readJournalStoredItem(db, PREFIX, row.payload_json, row.output_blob)
  expect(hydrated.body.kind).toBe('tool-call')
  if (hydrated.body.kind === 'tool-call') {
    expect(hydrated.body.output?.head).toContain('RECAPPED-START')
    expect(hydrated.body.output?.head).toContain('RECAPPED-END')
    expect(hydrated.body.output?.truncated).toBe(true)
    expect(Buffer.byteLength(hydrated.body.output?.head ?? '', 'utf8')).toBeLessThanOrEqual(
      JOURNAL_TOOL_OUTPUT_CAP_BYTES
    )
  }

  const forms = readJournalDomainClientForms(db, TARGET, ['recap-wire-blob'])
  const form = forms.get('recap-wire-blob')
  expect(form).toBeDefined()
  expect(form?.item.body.kind).toBe('tool-call')
  if (form?.item.body.kind === 'tool-call') {
    expect(form.item.body.output?.head).toContain('RECAPPED-START')
    expect(form.item.body.output?.truncated).toBe(true)
    expect(form.item.body.output?.byteLength).toBe(
      hydrated.body.kind === 'tool-call' ? hydrated.body.output?.byteLength : -1
    )
  }
})

it('compacts wire_version=-1 rows in both the bounded writer pass and the oversized reader pass', () => {
  const db = openDb()
  const boundedOutput = `COMPRESSED-BOUNDED-START\n${'bounded compressed line\n'.repeat(3_500)}COMPRESSED-BOUNDED-END`
  const boundedTool = makeToolItem('v-neg1-bounded', 1, boundedOutput)
  const boundedLegacy = legacyStoredRow(boundedTool, boundedOutput)
  const oversizedOutput = `COMPRESSED-OVER-START\n${'oversized compressed line\n'.repeat(30_000)}COMPRESSED-OVER-END`
  const oversizedTool = makeToolItem('v-neg1-oversized', 2, oversizedOutput)
  const oversizedLegacy = legacyStoredRow(oversizedTool, oversizedOutput)
  const staleWire = journalDomainItemWire(
    makeToolItem('stale-wire', 1, 'STALE-UNCAPPED-MARKER\n'.repeat(2_000))
  )
  expect(staleWire.wireVersion).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
  expect(staleWire.wireBlob).not.toBeNull()

  insertRawRow(db, boundedTool, {
    ordinal: 1,
    payloadJson: boundedLegacy.payloadJson,
    blob: boundedLegacy.blob,
    wireVersion: JOURNAL_COMPRESSED_WIRE_VERSION,
    wireBytes: staleWire.wireBytes,
    wireJson: null,
    wireBlob: staleWire.wireBlob
  })
  insertRawRow(db, oversizedTool, {
    ordinal: 2,
    payloadJson: oversizedLegacy.payloadJson,
    blob: oversizedLegacy.blob,
    wireVersion: JOURNAL_COMPRESSED_WIRE_VERSION,
    wireBytes: staleWire.wireBytes,
    wireJson: null,
    wireBlob: staleWire.wireBlob
  })

  // Writer slices handle the bounded row and hand off the oversized wire_version=-1 row to the reader;
  // a slow runner can spend the 5 ms slice on the bounded row, so the handoff may come a slice later.
  let first = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
  for (let slice = 0; first.oversizedRowId === undefined && first.more && slice < 10; slice++) {
    first = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
  }
  const oversizedRowId = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('v-neg1-oversized')!.rowid
  )
  expect(first.oversizedRowId).toBe(oversizedRowId)

  const prepared = prepareOversizedStoredOutputRow(db, oversizedRowId)
  expect(prepared.action).toBe('update')
  if (prepared.action === 'update') {
    expect(prepared.wireVersion).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
    expect(prepared.wireJson).toBeNull()
    expectBlob(prepared.wireBlob)
  }
  runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
  drainCompaction(db)

  const forms = readJournalDomainClientForms(db, TARGET, ['v-neg1-bounded', 'v-neg1-oversized'])
  for (const [id, startMarker, endMarker] of [
    ['v-neg1-bounded', 'COMPRESSED-BOUNDED-START', 'COMPRESSED-BOUNDED-END'],
    ['v-neg1-oversized', 'COMPRESSED-OVER-START', 'COMPRESSED-OVER-END']
  ] as const) {
    const row = readRow(db, id)
    expect(row.wire_version).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
    expect(row.wire_json).toBeNull()
    expectBlob(row.wire_blob)
    const parsed: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
    expect(parsed.body.kind === 'tool-call' ? parsed.body.output?.head : null).toBe('')
    const hydrated = readJournalStoredItem(db, PREFIX, row.payload_json, row.output_blob)
    expect(hydrated.body.kind).toBe('tool-call')
    if (hydrated.body.kind === 'tool-call') {
      expect(hydrated.body.output?.head).toContain(startMarker)
      expect(hydrated.body.output?.head).toContain(endMarker)
      expect(Buffer.byteLength(hydrated.body.output?.head ?? '', 'utf8')).toBeLessThanOrEqual(
        JOURNAL_TOOL_OUTPUT_CAP_BYTES
      )
    }
    const form = forms.get(id)
    expect(form?.item.body.kind).toBe('tool-call')
    if (form?.item.body.kind === 'tool-call') {
      expect(form.item.body.output?.head).toContain(startMarker)
      expect(form.item.body.output?.head).not.toContain('STALE-UNCAPPED-MARKER')
      expect(form.item.body.output?.truncated).toBe(true)
    }
  }
})

it('skips direct writeCappedRow updates whose payload+wire_blob+output_blob exceeds 512 KiB', () => {
  const db = openDb()
  // Deterministic semi-compressible ~400 KiB input + ~81 KiB output: payload is ~481 KiB (< 512 KiB)
  // while recapping produces a ~205 KiB wire_blob so total UPDATE bytes (~604 KiB) exceed 512 KiB.
  let seed = 0x12345678
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
  let noisy = ''
  for (let i = 0; i < 250_000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    noisy += alphabet[(seed >>> 20) & 63]
  }
  const inputText = `${noisy}${'a'.repeat(149_000)}`
  const outputText = 'x'.repeat(82_000)
  const item: AgentJournalRenderItem = {
    itemId: 'direct-write-over-512k',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'direct-write-over-512k',
      input: { data: inputText },
      state: 'completed',
      output: {
        head: outputText,
        byteLength: outputText.length,
        digest: 'd-direct-over',
        truncated: false
      }
    }
  }
  const rawPayload = JSON.stringify(item)
  const rawPayloadBytes = Buffer.byteLength(rawPayload, 'utf8')
  expect(rawPayloadBytes).toBeGreaterThan(470_000)
  expect(rawPayloadBytes).toBeLessThan(STORED_OUTPUT_WRITER_MAX_BYTES)

  const capped = capJournalToolOutput(item, undefined)
  expect(capped).not.toBe(item)
  const cappedPayload = JSON.stringify(capped)
  const cappedStored = storeJournalItemOutput(capped)!
  const cappedWire = journalDomainItemWire(capped, cappedPayload)
  expect(cappedWire.wireVersion).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
  expectBlob(cappedWire.wireBlob)
  const wouldWriteBytes = preparedStoredOutputBytes({
    payloadJson: JSON.stringify(cappedStored.item),
    wireJson: cappedWire.wireJson,
    wireBlob: cappedWire.wireBlob,
    detailJson: cappedWire.detailJson,
    outputBlob: cappedStored.blob
  })
  expect(wouldWriteBytes).toBeGreaterThan(STORED_OUTPUT_WRITER_MAX_BYTES)

  insertRawRow(db, item, {
    ordinal: 1,
    payloadJson: rawPayload,
    blob: null,
    wireVersion: JOURNAL_COMPRESSED_WIRE_VERSION,
    wireBytes: cappedWire.wireBytes,
    wireJson: null,
    wireBlob: null
  })
  const rowid = Number(
    db.prepare('SELECT rowid FROM journal_items WHERE item_id=?').get('direct-write-over-512k')!
      .rowid
  )

  const result = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
  expect(result).toEqual({ kind: 'stored-output-compaction', more: false })

  const after = readRow(db, 'direct-write-over-512k')
  expect(after.payload_json).toBe(rawPayload)
  expect(after.output_blob).toBeNull()
  const cursor = Number(
    db
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get(JOURNAL_STORED_OUTPUT_CURSOR)!.value
  )
  expect(cursor).toBe(rowid)
})
