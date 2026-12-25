import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { runJournalTransaction } from '../database/journal-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { fittingJournalDomainEventCount } from '../history/journal-domain-history-event-fit'
import {
  admitJournalDomainHistoryGroups,
  selectJournalDomainHistoryWindow
} from '../history/journal-domain-history-window'
import {
  journalDomainClientFormColumns,
  readJournalDomainClientItems
} from '../items/journal-domain-item-presentation'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  cleanupJournalDerivedJsonPage,
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR
} from './journal-derived-json-cleanup'

// 1. One cleanup page must do constant bounded work regardless of total table size (N vs 10N),
//    skip oversized >512 KiB records without rewriting them, and write zero WAL frames once finished.
// 2. History page admission and client-form reads on >16 KiB stored tool outputs must size rows
//    from headers alone (zero admission body reads), never read output_blob or payload_json, and
//    decompress only the bounded ~16 KiB wire_blob regardless of full output size (32 KiB vs 1 MiB).

const directories: string[] = []
// Freeze performance.now() so the cooperative 5 ms slice cutoff cannot skew N vs 10N comparisons on busy runners.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['performance'] })
})
afterAll(() => {
  vi.useRealTimers()
})
afterEach(() => {
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildLegacyTable(rowCount: number) {
  const dir = mkdtempSync(join(tmpdir(), 'derived-json-cleanup-perf-'))
  directories.push(dir)
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  db.pragma('wal_autocheckpoint = 0')
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',?,1)`
  ).run(rowCount)
  const insert = db.prepare(
    `INSERT INTO journal_items(
      session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
      hidden,root,kind,message_role,wire_version,wire_bytes,wire_json,outline_source_json,
      payload_json,placement_json
    ) VALUES('chat','epoch',?,?,2,?,0,1,0,?,?,?,1,?,?,?,'{"itemId":"x"}','{"itemId":"x"}')`
  )
  const fakeOutline = JSON.stringify({ item: { itemId: 'x', padding: 'o'.repeat(700) } })
  const fakeWire = JSON.stringify({ itemId: 'x', head: 'w'.repeat(17_000) })
  runJournalTransaction(db, () => {
    for (let i = 1; i <= rowCount; i++) {
      const isUser = i % 10 === 0
      const hasWire = !isUser && i % 5 === 0
      insert.run(
        `item-${i}`,
        i,
        i,
        1,
        isUser ? 'message' : 'tool-call',
        isUser ? 'user' : null,
        hasWire ? fakeWire.length : null,
        hasWire ? fakeWire : null,
        fakeOutline
      )
    }
  })
  db.pragma('wal_checkpoint(TRUNCATE)')
  return db
}

function measureSinglePage(rowCount: number) {
  const db = buildLegacyTable(rowCount)
  try {
    const result = runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db))
    const walFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
    const cursor = Number(
      db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)!.value
    )
    const clearedOutline = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM journal_items WHERE kind='tool-call' AND outline_source_json IS NULL`
        )
        .get()!.c
    )
    return { result, walFrames, cursor, clearedOutline }
  } finally {
    db.close()
  }
}

function buildToolOutputText(targetBytes: number, seed: number): string {
  const lines: string[] = []
  let length = 0
  let line = 0
  while (length < targetBytes) {
    // Distinct hex lines keep zstd compression realistic so 1 MiB blobs grow proportionally to body size.
    const chunk = `${seed.toString(36)}:${line.toString(36)}:${((seed * 2654435761 + line * 40503) >>> 0).toString(16)} payload\n`
    lines.push(chunk)
    length += chunk.length
    line++
  }
  return lines.join('')
}

function measureHistoryWireRead(itemCount: number, outputBytesPerItem: number) {
  const dir = mkdtempSync(join(tmpdir(), 'history-wire-perf-'))
  directories.push(dir)
  const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
  const target = { sessionId: 'chat-h', epoch: 'epoch-h' }
  try {
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES(?,?,?,1000,1)`
    ).run(target.sessionId, 'workspace', target.epoch)
    const itemIds: string[] = []
    runJournalTransaction(db, () => {
      for (let i = 1; i <= itemCount; i++) {
        const text = buildToolOutputText(outputBytesPerItem, i)
        const itemId = `tool-${i}`
        itemIds.push(itemId)
        const item: AgentJournalRenderItem = {
          itemId,
          revision: 2,
          sequence: i,
          observedAt: 1_000 + i,
          turnScope: { kind: 'thread' },
          body: {
            kind: 'diff',
            path: `src/file-${i}.ts`,
            patch: {
              head: text,
              byteLength: Buffer.byteLength(text, 'utf8'),
              digest: `digest-${i}`,
              truncated: false
            }
          }
        }
        writeJournalDomainCurrentItem(db, target, {
          item,
          ordinal: i,
          hidden: false,
          ownerFence: 1
        })
      }
    })

    // 1. Header admission must size every row from record headers (bytes !== null), zero stale rows.
    const window = selectJournalDomainHistoryWindow(
      db,
      'session_id=? AND epoch=? AND hidden=0',
      [target.sessionId, target.epoch],
      10_000,
      itemCount
    )
    const staleHeaders = window.filter((header) => header.bytes === null).length
    const forms = new Map()
    const admitted = admitJournalDomainHistoryGroups(
      window,
      HISTORY_PAGE_CONTENT_BUDGET_BYTES,
      db,
      target,
      forms
    )
    // Because every header carries exact wire_bytes, admission never hydrates a single body/blob.
    const formsHydratedDuringAdmission = forms.size

    // 2. Catch-up admission also sizes every touched row from headers without body hydration.
    const catchupForms = new Map()
    const catchup = fittingJournalDomainEventCount(
      db,
      target,
      itemIds.map((id, idx) => ({
        kind: 'outcome' as const,
        epoch: target.epoch,
        seq: idx + 1,
        itemIds: [id],
        submissionIds: []
      })),
      HISTORY_PAGE_CONTENT_BUDGET_BYTES,
      catchupForms
    )
    const formsHydratedDuringCatchup = catchupForms.size

    // 3. Real client-form SQL selects ONLY wire_blob (never output_blob or payload_json).
    const selectedRows = db
      .prepare(
        `SELECT ${journalDomainClientFormColumns()} FROM json_each(?) wanted
        CROSS JOIN journal_items item
        WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value AND item.hidden=0`
      )
      .all(JSON.stringify(itemIds), target.sessionId, target.epoch)

    let outputBlobsRead = 0
    let payloadJsonsRead = 0
    let totalWireBlobBytes = 0
    let totalDecompressedWireBytes = 0
    for (const row of selectedRows) {
      if (row.output_blob !== null) {
        outputBlobsRead++
      }
      if (row.client_json !== null) {
        payloadJsonsRead++
      }
      if (!(row.wire_blob instanceof Uint8Array)) {
        throw new Error('expected wire_blob Uint8Array')
      }
      const wireBlob = row.wire_blob
      totalWireBlobBytes += wireBlob.byteLength
      totalDecompressedWireBytes += zstdDecompressSync(wireBlob.subarray(1)).byteLength
    }
    const totalStoredOutputBlobBytes = Number(
      db.prepare('SELECT SUM(octet_length(output_blob)) AS b FROM journal_items').get()!.b
    )

    // 4. Real client items return all shortened 16 KiB wire heads cleanly.
    const rendered = readJournalDomainClientItems(db, target, itemIds)
    return {
      staleHeaders,
      admittedCount: admitted.groups.length,
      catchupLimit: catchup.limit,
      formsHydratedDuringAdmission,
      formsHydratedDuringCatchup,
      outputBlobsRead,
      payloadJsonsRead,
      totalWireBlobBytes,
      totalDecompressedWireBytes,
      totalStoredOutputBlobBytes,
      renderedCount: rendered.length,
      allShortened: rendered.every((item) => item.shortened === true)
    }
  } finally {
    db.close()
  }
}

it('bounds single-page cleanup work to a constant across N and 10N rows and does zero work once finished', () => {
  const small = measureSinglePage(600)
  const large = measureSinglePage(6_000)

  expect(small.result.more).toBe(true)
  expect(large.result.more).toBe(true)
  // With performance.now() frozen, both N and 10N hit the exact deterministic 64-row cap
  // (cursor 71, 64 updated, 23 WAL frames) rather than varying with wall-clock jitter.
  expect(small.clearedOutline).toBe(64)
  expect(large.clearedOutline).toBe(64)
  expect(small.cursor).toBe(71)
  expect(large.cursor).toBe(71)
  expect(large.walFrames).toBe(small.walFrames)
  expect(small.walFrames).toBeLessThanOrEqual(28)

  // Once the cursor reaches the end of a 600-row table, a follow-up call writes zero WAL frames.
  const db = buildLegacyTable(600)
  try {
    while (runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db)).more) {
      // Drain completely.
    }
    db.pragma('wal_checkpoint(TRUNCATE)')
    const idleResult = runJournalTransaction(db, () => cleanupJournalDerivedJsonPage(db))
    const idleFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
    expect(idleResult).toEqual({ kind: 'derived-json-cleanup', more: false })
    expect(idleFrames).toBe(0)
  } finally {
    db.close()
  }
})

it('keeps history admission header-only, skips output_blob completely, and keeps wire decompression O(16 KiB) as outputs scale 32x', () => {
  const small = measureHistoryWireRead(20, 32 * 1024)
  const large = measureHistoryWireRead(20, 1024 * 1024)

  for (const run of [small, large]) {
    expect(run.staleHeaders).toBe(0)
    expect(run.admittedCount).toBe(20)
    expect(run.catchupLimit).toBe(20)
    expect(run.formsHydratedDuringAdmission).toBe(0)
    expect(run.formsHydratedDuringCatchup).toBe(0)
    expect(run.outputBlobsRead).toBe(0)
    expect(run.payloadJsonsRead).toBe(0)
    expect(run.renderedCount).toBe(20)
    expect(run.allShortened).toBe(true)
  }

  // Full stored output blobs grew >5x between 32 KiB and 1 MiB outputs, while history reads
  // never touched output_blob and decompressed only the constant ~16 KiB wire_blob.
  expect(large.totalStoredOutputBlobBytes).toBeGreaterThan(small.totalStoredOutputBlobBytes * 5)
  expect(large.totalDecompressedWireBytes).toBeLessThanOrEqual(
    Math.ceil(small.totalDecompressedWireBytes * 1.05)
  )
  expect(large.totalWireBlobBytes).toBeLessThanOrEqual(Math.ceil(small.totalWireBlobBytes * 1.05))
  expect(large.totalDecompressedWireBytes).toBeLessThan(20 * 20 * 1024)
})
