import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { runJournalTransaction } from '../database/journal-database'
import {
  JOURNAL_DOMAIN_SCHEMA_VERSION,
  migrateJournalDomainSchema
} from '../database/journal-domain-migrations'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { readJournalDomainOutline } from '../outline/journal-domain-outline'
import { readJournalDomainItemDetail } from '../items/journal-domain-item-presentation'
import { readJournalDomainHistoryPage } from '../history/journal-domain-history-page'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { agentJournalItemForWire } from '../../agent-session-wire/publication/history/agent-session-item-wire-form'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from '../items/journal-domain-item-wire'
import { setJournalStoredOutputWrites } from '../output/journal-stored-output'
import {
  cleanupJournalDerivedJsonPage,
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR
} from './journal-derived-json-cleanup'
import { applyJournalSqlMaintenance } from '../journal-sql-maintenance'
import { readJournalSqlDatabase } from '../chat-reads/journal-sql-database-read'
import { JournalSqlBackgroundMaintenance } from './journal-sql-background-maintenance'
import { JournalSqlActivity } from './journal-sql-activity'

const TARGET = { sessionId: 'chat-1', epoch: 'epoch-1' }
const LARGE_OUTPUT = Array.from(
  { length: 400 },
  (_, index) => `line-${String(index).padStart(4, '0')} tool output content exceeding sixteen KiB\n`
).join('')
const LARGE_PATCH = `@@ -1,4 +1,4 @@\n${Array.from(
  { length: 600 },
  (_, index) => `+added diff line ${index} with distinct context payload\n`
).join('')}`
const SMALL_OUTPUT = 'ok\n'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
  setJournalStoredOutputWrites(true)
  vi.useRealTimers()
})

function openMemoryDb() {
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES(?,?,?,100,1)`
  ).run(TARGET.sessionId, 'workspace-1', TARGET.epoch)
  return db
}

function writeItems(db: Database.Database, items: readonly AgentJournalRenderItem[]) {
  runJournalTransaction(db, () => {
    for (const [index, item] of items.entries()) {
      writeJournalDomainCurrentItem(db, TARGET, {
        item,
        ordinal: index + 1,
        hidden: false,
        ownerFence: 1
      })
    }
  })
}

function buildConversationItems(): AgentJournalRenderItem[] {
  const turn1Scope = { kind: 'turn' as const, turnItemId: 'turn-1' }
  const turn2Scope = { kind: 'turn' as const, turnItemId: 'turn-2' }
  return [
    {
      itemId: 'user-1',
      revision: 1,
      sequence: 1,
      observedAt: 1_000,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Inspect the database growth and summarize findings.' }]
      }
    },
    {
      itemId: 'turn-1',
      revision: 1,
      sequence: 2,
      observedAt: 1_001,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'turn',
        turnId: 't-1',
        state: 'completed',
        userItemId: 'user-1',
        startedAt: 1_001,
        completedAt: 1_500
      }
    },
    {
      itemId: 'reasoning-1',
      revision: 1,
      sequence: 3,
      observedAt: 1_010,
      turnScope: turn1Scope,
      body: {
        kind: 'message',
        role: 'reasoning',
        state: 'completed',
        blocks: [{ type: 'text', text: 'Checking SQLite table sizes first.' }]
      }
    },
    {
      itemId: 'tool-large',
      revision: 2,
      sequence: 4,
      observedAt: 1_020,
      turnScope: turn1Scope,
      body: {
        kind: 'tool-call',
        name: 'shell',
        callId: 'call-large',
        input: { command: 'sqlite3 db .dbinfo' },
        state: 'completed',
        output: {
          head: LARGE_OUTPUT,
          byteLength: Buffer.byteLength(LARGE_OUTPUT, 'utf8'),
          digest: 'digest-large',
          truncated: false
        }
      }
    },
    {
      itemId: 'tool-small',
      revision: 2,
      sequence: 5,
      observedAt: 1_030,
      turnScope: turn1Scope,
      body: {
        kind: 'tool-call',
        name: 'shell',
        callId: 'call-small',
        input: { command: 'true' },
        state: 'completed',
        output: {
          head: SMALL_OUTPUT,
          byteLength: Buffer.byteLength(SMALL_OUTPUT, 'utf8'),
          digest: 'digest-small',
          truncated: false
        }
      }
    },
    {
      itemId: 'diff-large',
      revision: 1,
      sequence: 6,
      observedAt: 1_040,
      turnScope: turn1Scope,
      body: {
        kind: 'diff',
        path: 'src/index.ts',
        patch: {
          head: LARGE_PATCH,
          byteLength: Buffer.byteLength(LARGE_PATCH, 'utf8'),
          digest: 'digest-patch',
          truncated: false
        }
      }
    },
    {
      itemId: 'subagent-tool',
      revision: 2,
      sequence: 7,
      observedAt: 1_050,
      turnScope: turn1Scope,
      agentId: 'child-1',
      producerKind: 'agent',
      body: {
        kind: 'tool-call',
        name: 'Read',
        callId: 'call-sub',
        input: { file_path: 'README.md' },
        state: 'completed',
        output: {
          head: SMALL_OUTPUT,
          byteLength: Buffer.byteLength(SMALL_OUTPUT, 'utf8'),
          digest: 'digest-sub',
          truncated: false
        }
      }
    },
    {
      itemId: 'subagent-assistant',
      revision: 1,
      sequence: 8,
      observedAt: 1_060,
      turnScope: turn1Scope,
      agentId: 'child-1',
      producerKind: 'agent',
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Subagent reply should never enter root outline.' }]
      }
    },
    {
      itemId: 'assistant-1',
      revision: 1,
      sequence: 9,
      observedAt: 1_070,
      turnScope: turn1Scope,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Derived columns account for 3.9 GB on disk.' }]
      }
    },
    {
      itemId: 'status-clear',
      revision: 1,
      sequence: 10,
      observedAt: 1_600,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 1_600 }
      }
    },
    {
      itemId: 'user-2',
      revision: 1,
      sequence: 11,
      observedAt: 2_000,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Now write PR 1.' }]
      }
    },
    {
      itemId: 'turn-2',
      revision: 1,
      sequence: 12,
      observedAt: 2_001,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'turn',
        turnId: 't-2',
        state: 'completed',
        userItemId: 'user-2',
        startedAt: 2_001,
        completedAt: 2_500
      }
    },
    {
      itemId: 'assistant-2',
      revision: 1,
      sequence: 13,
      observedAt: 2_100,
      turnScope: turn2Scope,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'Implementing selective outline and compressed wire forms.' }
        ]
      }
    }
  ]
}

/** Seed legacy pre-PR1 uncompressed wire_json and full-table outline_source_json for parity/backfill tests. */
function seedLegacyDerivedColumns(db: Database.Database, items: readonly AgentJournalRenderItem[]) {
  const setOutline = db.prepare(
    'UPDATE journal_items SET outline_source_json=? WHERE session_id=? AND epoch=? AND item_id=?'
  )
  const setWire = db.prepare(
    `UPDATE journal_items
      SET wire_version=?, wire_bytes=?, wire_json=?, wire_blob=NULL
    WHERE session_id=? AND epoch=? AND item_id=?`
  )
  for (const item of items) {
    const existing = db
      .prepare(
        'SELECT outline_source_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
      )
      .get(TARGET.sessionId, TARGET.epoch, item.itemId)
    if (existing?.outline_source_json === null) {
      const { body: _body, ...placement } = item
      const legacyOutline = JSON.stringify({
        item: { ...placement, body: { kind: 'status', text: '' } },
        message:
          item.agentId === undefined &&
          (item.body.kind === 'tool-call' || item.body.kind === 'diff')
            ? {
                id: item.itemId,
                role: 'assistant',
                blocks: [{ type: 'tool-call', name: '', input: null, callId: item.itemId }],
                journalPosition: { sequence: item.sequence, index: item.sequenceIndex ?? 0 },
                journalRevision: item.revision
              }
            : null,
        preview: null,
        reply: null
      })
      setOutline.run(legacyOutline, TARGET.sessionId, TARGET.epoch, item.itemId)
    }
    if (item.body.kind === 'tool-call' || item.body.kind === 'diff') {
      const wire = agentJournalItemForWire(item)
      if (wire.item !== item) {
        setWire.run(
          AGENT_SESSION_ITEM_WIRE_VERSION,
          wire.bytes,
          JSON.stringify(wire.item),
          TARGET.sessionId,
          TARGET.epoch,
          item.itemId
        )
      }
    }
  }
}

describe('selective outline_source_json, compressed wire_blob, and resumable cleanup', () => {
  it('resumes backfill across restarts, compresses legacy wire_json, skips oversized rows, preserves stop-note/detail rows, and stops cleanly', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const db = openMemoryDb()
    const baseItems = buildConversationItems()
    // Add enough legacy rows (>64 PAGE_ROWS) so cleanup spans multiple pages and resumes mid-table.
    const extraTools: AgentJournalRenderItem[] = Array.from({ length: 140 }, (_, index) => ({
      itemId: `extra-tool-${index}`,
      revision: 2,
      sequence: 20 + index,
      observedAt: 3_000 + index,
      turnScope: { kind: 'turn', turnItemId: 'turn-2' },
      body: {
        kind: 'tool-call',
        name: 'shell',
        callId: `call-extra-${index}`,
        input: { command: `echo ${index}` },
        state: 'completed',
        output: {
          head: index % 5 === 0 ? LARGE_OUTPUT : SMALL_OUTPUT,
          byteLength: Buffer.byteLength(index % 5 === 0 ? LARGE_OUTPUT : SMALL_OUTPUT, 'utf8'),
          digest: `digest-extra-${index}`,
          truncated: false
        }
      }
    }))
    const allItems = [...baseItems, ...extraTools]
    writeItems(db, allItems)
    seedLegacyDerivedColumns(db, allItems)

    // Mark one tool row with detail_json and another with original_stop_note_json to verify preservation.
    db.prepare(
      `UPDATE journal_items SET detail_json='{"kept":true}' WHERE session_id=? AND epoch=? AND item_id='extra-tool-0'`
    ).run(TARGET.sessionId, TARGET.epoch)
    db.prepare(
      `UPDATE journal_items SET original_stop_note_json='{"stop":true}' WHERE session_id=? AND epoch=? AND item_id='extra-tool-5'`
    ).run(TARGET.sessionId, TARGET.epoch)

    // Seed an oversized >512 KiB inline payload whose output itself is short (so stored-output
    // compaction leaves it inline) with a redundant outline to verify derived-JSON backfill skips
    // oversized record rewrites while advancing its cursor.
    const hugeInput = 'x'.repeat(600_000)
    const oversizedItem: AgentJournalRenderItem = {
      itemId: 'oversized-inline-tool',
      revision: 1,
      sequence: 200,
      observedAt: 9_000,
      turnScope: { kind: 'turn', turnItemId: 'turn-2' },
      body: {
        kind: 'tool-call',
        name: 'shell',
        callId: 'call-huge',
        input: { command: hugeInput },
        state: 'completed',
        output: {
          head: 'ok',
          byteLength: 2,
          digest: 'digest-huge',
          truncated: false
        }
      }
    }
    const oversizedWire = agentJournalItemForWire(oversizedItem)
    const { body: _oversizedBody, ...oversizedPlacement } = oversizedItem
    const oversizedLegacyOutline = JSON.stringify({
      item: { ...oversizedPlacement, body: { kind: 'status', text: '' } },
      message: null,
      preview: null,
      reply: null
    })
    db.prepare(
      `INSERT INTO journal_items(
        session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
        hidden,root,kind,message_role,wire_version,wire_bytes,wire_json,outline_source_json,
        payload_json,placement_json
      ) VALUES(?,?,'oversized-inline-tool',200,1,200,0,1,0,1,'tool-call',NULL,1,?,?,?,?,?)`
    ).run(
      TARGET.sessionId,
      TARGET.epoch,
      oversizedWire.bytes,
      JSON.stringify(oversizedWire.item),
      oversizedLegacyOutline,
      JSON.stringify(oversizedItem),
      JSON.stringify(oversizedPlacement)
    )

    const outlineBefore = readJournalDomainOutline(
      new JournalSqlScope(db, TARGET.sessionId, TARGET.epoch),
      64 * 1024
    ).outline
    const pageBefore = readJournalDomainHistoryPage(db, {
      sessionId: TARGET.sessionId,
      direction: 'tail',
      limit: 50
    })

    // First page must bound progress and advance the persisted cursor without finishing the whole table.
    const firstPage = cleanupJournalDerivedJsonPage(db)
    expect(firstPage).toEqual({ kind: 'derived-json-cleanup', more: true })
    const midCursor = Number(
      db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)!.value
    )
    expect(midCursor).toBeGreaterThan(0)
    expect(midCursor).toBeLessThan(allItems.length)

    // Simulate restart via a fresh JournalSqlBackgroundMaintenance instance driving the rest to completion.
    const maintenanceCalls: string[] = []
    const maintenance = new JournalSqlBackgroundMaintenance(
      {
        maintain: async (operation) => {
          maintenanceCalls.push(operation.kind)
          return runJournalTransaction(db, () => applyJournalSqlMaintenance(db, operation))
        }
      },
      { database: async (operation) => readJournalSqlDatabase(db, operation) },
      {
        importGeneration: 0,
        rememberListedHead: () => false,
        ensure: async () => null,
        compareLegacyChats: async () => {},
        deferred: () => false,
        resumed: () => false,
        passCompleted: () => {},
        deferPass: () => {}
      },
      new JournalSqlActivity(),
      (error) => {
        throw error
      }
    )
    cleanups.push(() => maintenance.stop())
    await maintenance.start()
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()

    const cleanupPagesRun = maintenanceCalls.filter(
      (kind) => kind === 'derived-json-cleanup'
    ).length
    expect(cleanupPagesRun).toBeGreaterThan(0)

    // After completion, subsequent periodic ticks perform zero derived-json-cleanup calls.
    maintenanceCalls.length = 0
    await vi.advanceTimersByTimeAsync(60_000)
    await maintenance.settled()
    expect(maintenanceCalls.filter((kind) => kind === 'derived-json-cleanup')).toEqual([])

    // Verify final column state (all normal non-outline cleared and eligible wire_json compressed).
    const remainingNonOutline = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM journal_items
          WHERE item_id != 'oversized-inline-tool'
            AND outline_source_json IS NOT NULL
            AND NOT (root=1 AND (kind IN ('turn','status') OR (kind='message' AND message_role IN ('user','assistant'))))`
        )
        .get()!.c
    )
    expect(remainingNonOutline).toBe(0)

    const remainingUncompressedWire = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM journal_items
          WHERE item_id != 'oversized-inline-tool'
            AND wire_json IS NOT NULL AND kind IN ('tool-call','diff')
            AND detail_json IS NULL AND original_stop_note_json IS NULL`
        )
        .get()!.c
    )
    expect(remainingUncompressedWire).toBe(0)

    // Backfilled row has wire_version=-1, exact wire_bytes, wire_json=NULL, wire_blob set, and full detail intact.
    const backfilledRow = db
      .prepare(
        `SELECT wire_version, wire_bytes, wire_json, octet_length(wire_blob) AS wire_blob_bytes
        FROM journal_items WHERE item_id='extra-tool-10'`
      )
      .get()!
    expect(backfilledRow.wire_version).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
    expect(backfilledRow.wire_json).toBeNull()
    expect(Number(backfilledRow.wire_bytes)).toBeGreaterThan(16 * 1024)
    expect(Number(backfilledRow.wire_blob_bytes)).toBeGreaterThan(0)
    expect(Number(backfilledRow.wire_blob_bytes)).toBeLessThan(
      Number(backfilledRow.wire_bytes) * 0.8
    )
    const backfilledDetail = readJournalDomainItemDetail(db, TARGET, 'extra-tool-10')
    expect(backfilledDetail?.body.kind === 'tool-call' && backfilledDetail.body.output?.head).toBe(
      LARGE_OUTPUT
    )

    // Rows with detail_json or original_stop_note_json retained wire_json and wire_version=1.
    for (const keptId of ['extra-tool-0', 'extra-tool-5']) {
      expect(
        db
          .prepare(
            'SELECT wire_version, wire_json IS NOT NULL AS has_wire FROM journal_items WHERE item_id=?'
          )
          .get(keptId)
      ).toEqual({ wire_version: AGENT_SESSION_ITEM_WIRE_VERSION, has_wire: 1 })
    }

    // Oversized >512 KiB row was skipped (not rewritten), and cursor advanced past its rowid.
    const oversizedRow = db
      .prepare(
        `SELECT rowid, outline_source_json IS NOT NULL AS has_outline, wire_json IS NOT NULL AS has_wire
        FROM journal_items WHERE item_id='oversized-inline-tool'`
      )
      .get()!
    expect(oversizedRow).toMatchObject({ has_outline: 1, has_wire: 1 })
    const finalCursor = Number(
      db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)!.value
    )
    expect(finalCursor).toBeGreaterThanOrEqual(Number(oversizedRow.rowid))

    // Outline and history page remain identical after cleanup.
    const outlineAfter = readJournalDomainOutline(
      new JournalSqlScope(db, TARGET.sessionId, TARGET.epoch),
      64 * 1024
    ).outline
    const pageAfter = readJournalDomainHistoryPage(db, {
      sessionId: TARGET.sessionId,
      direction: 'tail',
      limit: 50
    })
    expect(outlineAfter).toEqual(outlineBefore)
    expect(pageAfter).toEqual(pageBefore)
  })

  it('keeps user_version=2 and stays readable/writable by v1.4.265 open and fallback paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-derived-json-downgrade-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const filename = join(dir, 'agent-session-domain.db')
    const { db, readOnly } = openJournalDomainDatabase(filename)
    try {
      expect(readOnly).toBe(false)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES(?,?,?,100,1)`
      ).run(TARGET.sessionId, 'workspace-1', TARGET.epoch)
      const items = buildConversationItems()
      writeItems(db, items)
      seedLegacyDerivedColumns(db, items)
      while (cleanupJournalDerivedJsonPage(db).more) {
        // Drain full backfill.
      }
    } finally {
      db.close()
    }

    // Simulate v1.4.265 opening the store read-write: schema version <= 2, additive wire_blob ignored.
    const reopened = new Database(filename)
    cleanups.push(() => reopened.close())
    expect(Number(reopened.pragma('user_version', { simple: true }))).toBe(
      JOURNAL_DOMAIN_SCHEMA_VERSION
    )
    expect(JOURNAL_DOMAIN_SCHEMA_VERSION).toBe(2)

    // v1.4.265's exact outline query (`INDEXED BY journal_items_visible_position ... AND outline_source_json IS NOT NULL`).
    const v265OutlineSources = reopened
      .prepare(
        `SELECT outline_source_json FROM journal_items
        INDEXED BY journal_items_visible_position WHERE session_id=? AND epoch=? AND hidden=0
        AND outline_source_json IS NOT NULL ORDER BY sequence,sequence_index,ordinal`
      )
      .all(TARGET.sessionId, TARGET.epoch)
    expect(v265OutlineSources.length).toBe(7)

    // v1.4.265 sees wire_version=-1 (!== 1) + wire_json=NULL and falls back to untouched single-frame output_blob.
    const v265ToolRow = reopened
      .prepare(
        `SELECT wire_version, wire_json, payload_json, output_blob FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id='tool-large'`
      )
      .get(TARGET.sessionId, TARGET.epoch)!
    expect(v265ToolRow.wire_version).toBe(JOURNAL_COMPRESSED_WIRE_VERSION)
    expect(v265ToolRow.wire_version).not.toBe(AGENT_SESSION_ITEM_WIRE_VERSION)
    expect(v265ToolRow.wire_json).toBeNull()
    if (!(v265ToolRow.output_blob instanceof Uint8Array)) {
      throw new Error('expected output_blob Uint8Array')
    }
    const blob = v265ToolRow.output_blob
    expect(blob[0]).toBe(1)
    const v265Decompressed = JSON.parse(zstdDecompressSync(blob.subarray(1)).toString('utf8'))
    expect(v265Decompressed).toBe(LARGE_OUTPUT)

    // v1.4.265 can write a new row cleanly with zero schema refusal.
    runJournalTransaction(reopened, () => {
      writeJournalDomainCurrentItem(reopened, TARGET, {
        item: {
          itemId: 'v265-write-after-downgrade',
          revision: 1,
          sequence: 50,
          observedAt: 9_000,
          turnScope: { kind: 'thread' },
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'Still writable.' }]
          }
        },
        ordinal: 50,
        hidden: false,
        ownerFence: 1
      })
    })
    expect(
      reopened
        .prepare(`SELECT 1 AS ok FROM journal_items WHERE item_id='v265-write-after-downgrade'`)
        .get()
    ).toEqual({ ok: 1 })
  })
})
