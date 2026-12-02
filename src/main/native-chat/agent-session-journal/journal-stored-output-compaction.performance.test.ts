// Bounded slice cost contract for stored-output v2 compaction:
// 1. At N (400) and 10N (4,000) legacy preview rows, one writer slice does O(1) bounded work
//    (<= 512 headers scanned, <= 32 rows rewritten, <= 32 blob validations).
// 2. At N (400) and 10N (4,000) already-stripped rows, one writer slice does 0 writes and 0
//    blob decompressions.
// 3. An oversized 32 MiB inline tool output is handed off via oversizedRowId without loading or
//    parsing its JSON inside the writer transaction.
// 4. On-disk adverse backlogs (large wire_json/outline_source_json records + >2 MiB retained rows
//    + 4 MiB inline tool rows) keep every writer slice <= 100 ms and O(1) WAL frames at N and 10N,
//    and write 0 WAL frames once finished.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as Zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { runJournalTransaction } from './database/journal-database'
import {
  compactJournalStoredOutputPage,
  JOURNAL_STORED_OUTPUT_CURSOR
} from './journal-stored-output-compaction'
import {
  commitPreparedStoredOutputRow,
  prepareOversizedStoredOutputRow
} from './journal-stored-output-oversized'
import { hydrateJournalItemOutput, storeJournalItemOutput } from './journal-stored-output'

const decompressCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:zlib', async (load) => {
  const actual = await load<typeof Zlib>()
  return {
    ...actual,
    zstdDecompressSync: (...args: Parameters<typeof actual.zstdDecompressSync>) => {
      decompressCalls.count++
      return actual.zstdDecompressSync(...args)
    }
  }
})

const TARGET = { sessionId: 'chat-perf', epoch: 'epoch-1' }
const tempDirs: string[] = []

function seedStoredRows(count: number, withLegacyPreview: boolean): Database.Database {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES(?,?,?,?,1)`
  ).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, count)

  const text = 'legacy tool output line\n'.repeat(400)
  const template: AgentJournalRenderItem = {
    itemId: 'tool-0',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'tool-call',
      name: 'shell',
      callId: 'tool-0',
      input: { command: 'ls' },
      state: 'completed',
      output: {
        head: text,
        byteLength: Buffer.byteLength(text, 'utf8'),
        digest: 'digest-template',
        truncated: false
      }
    }
  }
  const stored = storeJournalItemOutput(template)!
  const rowItem: AgentJournalRenderItem = JSON.parse(JSON.stringify(stored.item))
  if (withLegacyPreview && rowItem.body.kind === 'tool-call' && rowItem.body.output) {
    rowItem.body.output.head = `${text.slice(0, 512)}\n…\n${text.slice(-512)}`
  }
  const wireBytes = Buffer.byteLength(JSON.stringify(template), 'utf8')

  const insert = db.prepare(
    `INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      hidden, kind, lifecycle_state, wire_version, wire_bytes, payload_json, output_blob
    ) VALUES(?, ?, ?, ?, 1, ?, 0, 1, 0, 'tool-call', 'completed', ?, ?, ?, ?)`
  )

  runJournalTransaction(db, () => {
    for (let i = 1; i <= count; i++) {
      const payload = {
        ...rowItem,
        itemId: `tool-${i}`,
        sequence: i,
        observedAt: i,
        body: { ...rowItem.body, callId: `tool-${i}` }
      }
      insert.run(
        TARGET.sessionId,
        TARGET.epoch,
        `tool-${i}`,
        i,
        i,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        wireBytes,
        JSON.stringify(payload),
        stored.blob
      )
    }
  })

  return db
}

afterEach(() => {
  decompressCalls.count = 0
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('stored-output v2 compaction slice cost contract', () => {
  it('bounds one writer slice to O(1) work at N (400) and 10N (4,000) for legacy and already-stripped rows', () => {
    for (const count of [400, 4_000]) {
      const legacyDb = seedStoredRows(count, true)
      try {
        decompressCalls.count = 0
        const page = runJournalTransaction(legacyDb, () =>
          compactJournalStoredOutputPage(legacyDb, true)
        )
        const cursor = Number(
          legacyDb
            .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
            .get(JOURNAL_STORED_OUTPUT_CURSOR)!.value
        )
        const stripped = Number(
          legacyDb
            .prepare(
              `SELECT COUNT(*) AS count FROM journal_items
               WHERE length(json_extract(payload_json, '$.body.output.head')) = 0`
            )
            .get()!.count
        )
        expect(page).toEqual({ kind: 'stored-output-compaction', more: true })
        expect(cursor).toBeGreaterThan(0)
        expect(cursor).toBeLessThanOrEqual(512)
        expect(stripped).toBeGreaterThan(0)
        expect(stripped).toBeLessThanOrEqual(32)
        expect(decompressCalls.count).toBeLessThanOrEqual(32)
      } finally {
        legacyDb.close()
      }

      const cleanDb = seedStoredRows(count, false)
      try {
        decompressCalls.count = 0
        const page = runJournalTransaction(cleanDb, () =>
          compactJournalStoredOutputPage(cleanDb, true)
        )
        expect(page).toEqual({ kind: 'stored-output-compaction', more: true })
        expect(decompressCalls.count).toBe(0)
      } finally {
        cleanDb.close()
      }
    }
  })

  it('hands off a 32 MiB inline tool row without parsing JSON inside the writer transaction', () => {
    const db = new Database(':memory:')
    try {
      migrateJournalDomainSchema(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,?,?,?,1)`
      ).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 1)
      const hugeOutput = 'x'.repeat(32 * 1024 * 1024)
      const payload = JSON.stringify({
        itemId: 'huge-32m',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'tool-call',
          name: 'shell',
          callId: 'huge-32m',
          input: { command: 'cat huge.log' },
          state: 'failed',
          output: {
            head: hugeOutput,
            byteLength: hugeOutput.length,
            digest: 'd-huge',
            truncated: false
          }
        }
      })
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          hidden, kind, lifecycle_state, wire_version, payload_json
        ) VALUES(?, ?, 'huge-32m', 1, 1, 1, 0, 1, 0, 'tool-call', 'failed', ?, ?)`
      ).run(TARGET.sessionId, TARGET.epoch, AGENT_SESSION_ITEM_WIRE_VERSION, payload)

      const parseSpy = vi.spyOn(JSON, 'parse')
      const page = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
      expect(page).toEqual({ kind: 'stored-output-compaction', more: true, oversizedRowId: 1 })
      expect(parseSpy).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  })

  it('hands off a tiny compressed blob whose expanded JSON exceeds 512 KiB without decompressing on the writer', () => {
    const db = new Database(':memory:')
    try {
      migrateJournalDomainSchema(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,?,?,?,1)`
      ).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 1)
      // 1 MiB of control chars compresses to <1 KiB but inflates to ~6 MiB of JSON.
      const escapedDiff = '\u0001'.repeat(1024 * 1024)
      const diffItem: AgentJournalRenderItem = {
        itemId: 'escaped-diff',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'diff',
          path: 'bin.dat',
          patch: {
            head: escapedDiff,
            byteLength: Buffer.byteLength(escapedDiff, 'utf8'),
            digest: 'd-escaped-diff',
            truncated: false
          }
        }
      }
      const stored = storeJournalItemOutput(diffItem)!
      expect(stored.blob.byteLength).toBeLessThan(4 * 1024)
      const legacy: AgentJournalRenderItem = JSON.parse(JSON.stringify(stored.item))
      if (legacy.body.kind === 'diff') {
        legacy.body.patch.head = 'legacy preview'
      }
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          hidden, kind, lifecycle_state, wire_version, wire_bytes, payload_json, output_blob
        ) VALUES(?, ?, 'escaped-diff', 1, 1, 1, 0, 1, 0, 'diff', NULL, ?, ?, ?, ?)`
      ).run(
        TARGET.sessionId,
        TARGET.epoch,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        Buffer.byteLength(JSON.stringify(diffItem), 'utf8'),
        JSON.stringify(legacy),
        stored.blob
      )

      decompressCalls.count = 0
      const page = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
      expect(page).toEqual({ kind: 'stored-output-compaction', more: true, oversizedRowId: 1 })
      expect(decompressCalls.count).toBe(0)

      // Reader prepares it off-writer and strips the preview while preserving exact hydrated parity.
      const prepared = prepareOversizedStoredOutputRow(db, 1)
      expect(prepared.action).toBe('update')
      runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
      const row = db
        .prepare('SELECT payload_json, output_blob FROM journal_items WHERE rowid=1')
        .get()!
      const raw: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
      expect(raw.body.kind === 'diff' && raw.body.patch.head).toBe('')
      expect(
        hydrateJournalItemOutput(
          raw,
          row.output_blob instanceof Uint8Array ? row.output_blob : null
        )
      ).toEqual(diffItem)
    } finally {
      db.close()
    }
  })

  it('skips already-stripped oversized blob rows without reading output_blob or handing off to reader', () => {
    const db = new Database(':memory:')
    try {
      migrateJournalDomainSchema(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,?,?,?,1)`
      ).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 1)
      const strippedItem = {
        itemId: 'stripped-big-blob',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'diff',
          path: 'large.patch',
          patch: {
            head: '',
            byteLength: 1024 * 1024,
            digest: 'd-big',
            truncated: true,
            stored: { truncated: false, jsonBytes: 1024 * 1024 + 2 }
          }
        }
      }
      const bigBlob = Buffer.alloc(600 * 1024, 0x42)
      db.prepare(
        `INSERT INTO journal_items(
          session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          hidden, kind, lifecycle_state, wire_version, wire_bytes, payload_json, output_blob
        ) VALUES(?, ?, 'stripped-big-blob', 1, 1, 1, 0, 1, 0, 'diff', NULL, ?, ?, ?, ?)`
      ).run(
        TARGET.sessionId,
        TARGET.epoch,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        1024 * 1024,
        JSON.stringify(strippedItem),
        bigBlob
      )

      decompressCalls.count = 0
      const prepareSpy = vi.spyOn(db, 'prepare')
      const page = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
      expect(page).toEqual({ kind: 'stored-output-compaction', more: false })
      expect(decompressCalls.count).toBe(0)
      // Direct reader call also skips before selecting output_blob.
      prepareSpy.mockClear()
      const direct = prepareOversizedStoredOutputRow(db, 1)
      expect(direct).toEqual({ kind: 'stored-output-prepared', rowid: 1, action: 'skip' })
      const blobQueries = prepareSpy.mock.calls.filter(([sql]) =>
        String(sql).includes('SELECT output_blob')
      )
      expect(blobQueries).toHaveLength(0)
    } finally {
      db.close()
    }
  })

  it('bounds writer slices <= 100 ms and O(1) WAL frames on adverse large-record backlogs at N (200) and 10N (2,000)', () => {
    const wire28k = JSON.stringify({ itemId: 'w', head: 'w'.repeat(28 * 1024) })
    const outline2k = JSON.stringify({ item: { itemId: 'o', pad: 'o'.repeat(2 * 1024) } })
    const hugeOutline2m = JSON.stringify({
      item: { itemId: 'big-o', pad: 'o'.repeat(2 * 1024 * 1024) }
    })
    const hugeDetail2m = JSON.stringify({ detail: 'd'.repeat(2 * 1024 * 1024) })
    const storedText = 'adverse legacy output line\n'.repeat(400)
    const template: AgentJournalRenderItem = {
      itemId: 'tpl',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'tool-call',
        name: 'shell',
        callId: 'tpl',
        input: { command: 'ls' },
        state: 'completed',
        output: {
          head: storedText,
          byteLength: Buffer.byteLength(storedText, 'utf8'),
          digest: 'digest-tpl',
          truncated: false
        }
      }
    }
    const stored = storeJournalItemOutput(template)!
    const legacyStored: AgentJournalRenderItem = JSON.parse(JSON.stringify(stored.item))
    if (legacyStored.body.kind === 'tool-call' && legacyStored.body.output) {
      legacyStored.body.output.head = `${storedText.slice(0, 512)}\n…\n${storedText.slice(-512)}`
    }
    const inlineText40k = 'inline tool output payload\n'.repeat(1500)
    const hugeInline4m = 'h'.repeat(4 * 1024 * 1024)

    const measureBacklog = (count: number) => {
      const startedAt = performance.now()
      const cpuStarted = process.cpuUsage()
      const dir = mkdtempSync(join(tmpdir(), 'stored-output-slice-budget-'))
      tempDirs.push(dir)
      const { db } = openJournalDomainDatabase(join(dir, 'agent-session-domain.db'))
      try {
        db.pragma('wal_autocheckpoint = 0')
        db.prepare(
          `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
           VALUES(?,?,?,?,1)`
        ).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, count + 2)
        const insert = db.prepare(
          `INSERT INTO journal_items(
            session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
            hidden, kind, lifecycle_state, wire_version, wire_bytes, wire_json, detail_json,
            outline_source_json, payload_json, output_blob
          ) VALUES(?, ?, ?, ?, 1, ?, 0, 1, 0, 'tool-call', 'completed', ?, ?, ?, ?, ?, ?, ?)`
        )
        runJournalTransaction(db, () => {
          for (let i = 1; i <= count; i++) {
            const isInline = i % 5 === 0
            if (isInline) {
              const payload = JSON.stringify({
                ...template,
                itemId: `row-${i}`,
                sequence: i,
                observedAt: i,
                body: {
                  ...template.body,
                  callId: `row-${i}`,
                  output: {
                    head: inlineText40k,
                    byteLength: Buffer.byteLength(inlineText40k, 'utf8'),
                    digest: `d-${i}`,
                    truncated: false
                  }
                }
              })
              insert.run(
                TARGET.sessionId,
                TARGET.epoch,
                `row-${i}`,
                i,
                i,
                AGENT_SESSION_ITEM_WIRE_VERSION,
                wire28k.length,
                wire28k,
                null,
                outline2k,
                payload,
                null
              )
            } else {
              const payload = JSON.stringify({
                ...legacyStored,
                itemId: `row-${i}`,
                sequence: i,
                observedAt: i,
                body: { ...legacyStored.body, callId: `row-${i}` }
              })
              insert.run(
                TARGET.sessionId,
                TARGET.epoch,
                `row-${i}`,
                i,
                i,
                AGENT_SESSION_ITEM_WIRE_VERSION,
                wire28k.length,
                wire28k,
                null,
                outline2k,
                payload,
                stored.blob
              )
            }
          }
          // Row with small payload/blob but >2 MiB retained outline_source_json.
          const bigRetainedPayload = JSON.stringify({
            ...legacyStored,
            itemId: 'huge-retained-outline',
            sequence: count + 1,
            observedAt: count + 1,
            body: { ...legacyStored.body, callId: 'huge-retained-outline' }
          })
          insert.run(
            TARGET.sessionId,
            TARGET.epoch,
            'huge-retained-outline',
            count + 1,
            count + 1,
            AGENT_SESSION_ITEM_WIRE_VERSION,
            wire28k.length,
            wire28k,
            null,
            hugeOutline2m,
            bigRetainedPayload,
            stored.blob
          )
          // Row with 4 MiB inline output + 2 MiB detail_json (capped cleanly off-writer).
          const bigInlinePayload = JSON.stringify({
            ...template,
            itemId: 'huge-inline-4m',
            sequence: count + 2,
            observedAt: count + 2,
            body: {
              ...template.body,
              callId: 'huge-inline-4m',
              state: 'failed',
              output: {
                head: hugeInline4m,
                byteLength: hugeInline4m.length,
                digest: 'd-huge-4m',
                truncated: false
              }
            }
          })
          insert.run(
            TARGET.sessionId,
            TARGET.epoch,
            'huge-inline-4m',
            count + 2,
            count + 2,
            AGENT_SESSION_ITEM_WIRE_VERSION,
            wire28k.length,
            wire28k,
            hugeDetail2m,
            outline2k,
            bigInlinePayload,
            null
          )
        })
        db.pragma('wal_checkpoint(TRUNCATE)')

        // First slice WAL frames measure single-slice rewrite bound directly.
        const slice1Start = performance.now()
        const first = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
        let maxSliceMs = performance.now() - slice1Start
        const firstSliceWalFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
        const firstSliceCursor = Number(
          db
            .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
            .get(JOURNAL_STORED_OUTPUT_CURSOR)!.value
        )

        let page = first
        let slices = 1
        let oversizedCommitted = 0
        while (page.more) {
          if (page.oversizedRowId !== undefined) {
            const prepared = prepareOversizedStoredOutputRow(db, page.oversizedRowId)
            const commitStart = performance.now()
            runJournalTransaction(db, () => commitPreparedStoredOutputRow(db, prepared, true))
            maxSliceMs = Math.max(maxSliceMs, performance.now() - commitStart)
            oversizedCommitted++
          }
          const start = performance.now()
          page = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
          maxSliceMs = Math.max(maxSliceMs, performance.now() - start)
          slices++
        }

        // Once finished, a follow-up call writes 0 WAL frames.
        db.pragma('wal_checkpoint(TRUNCATE)')
        const idle = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
        const idleWalFrames = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!.log)
        const cappedHuge = db
          .prepare('SELECT detail_json, output_blob FROM journal_items WHERE item_id=?')
          .get('huge-inline-4m')!
        const skippedHuge = db
          .prepare('SELECT payload_json FROM journal_items WHERE item_id=?')
          .get('huge-retained-outline')!
        const result = {
          firstSliceWalFrames,
          firstSliceCursor,
          maxSliceMs,
          slices,
          oversizedCommitted,
          idle,
          idleWalFrames,
          cappedHugeDetailNull: cappedHuge.detail_json === null,
          cappedHugeHasBlob: cappedHuge.output_blob instanceof Uint8Array,
          skippedHugeKeptPreview: String(skippedHuge.payload_json).includes('adverse legacy')
        }
        const cpu = process.cpuUsage(cpuStarted)
        console.info('[journal-performance]', {
          test: 'stored-output-compaction',
          backlog: count,
          slices: result.slices,
          firstSliceWalFrames: result.firstSliceWalFrames,
          maxSliceMs: Math.round(result.maxSliceMs),
          wallMs: Math.round(performance.now() - startedAt),
          cpuUserMs: Math.round(cpu.user / 1_000),
          cpuSystemMs: Math.round(cpu.system / 1_000)
        })
        return result
      } finally {
        db.close()
      }
    }

    const small = measureBacklog(200)
    const large = measureBacklog(2_000)

    for (const run of [small, large]) {
      expect(run.maxSliceMs).toBeLessThanOrEqual(100)
      // Each row is ~32-65 KiB record_bytes; 128 KiB slice rewrite budget yields at <= 4 rows.
      expect(run.firstSliceCursor).toBeGreaterThan(0)
      expect(run.firstSliceCursor).toBeLessThanOrEqual(5)
      expect(run.firstSliceWalFrames).toBeLessThanOrEqual(64)
      expect(run.oversizedCommitted).toBe(2)
      expect(run.idle).toEqual({ kind: 'stored-output-compaction', more: false })
      expect(run.idleWalFrames).toBe(0)
      expect(run.cappedHugeDetailNull).toBe(true)
      expect(run.cappedHugeHasBlob).toBe(true)
      expect(run.skippedHugeKeptPreview).toBe(true)
    }
    // Single-slice WAL frames stay O(1) across a 10x backlog jump.
    expect(large.firstSliceWalFrames).toBeLessThanOrEqual(small.firstSliceWalFrames + 8)
  })
})
