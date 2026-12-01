// Bounded slice cost contract for stored-output v2 compaction: one slice at N (400) and 10N (4,000)
// rows does O(1) bounded work (<= 512 headers scanned, <= 32 rows rewritten) and zero blob
// decompressions when stripping legacy inline previews on <= 64 KiB rows.
import type * as Zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { runJournalTransaction } from './database/journal-database'
import {
  compactJournalStoredOutputPage,
  JOURNAL_STORED_OUTPUT_CURSOR
} from './journal-stored-output-compaction'
import { storeJournalItemOutput } from './journal-stored-output'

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

function seedLegacyPreviewRows(count: number): Database.Database {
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
  const legacyItem: AgentJournalRenderItem = JSON.parse(JSON.stringify(stored.item))
  if (legacyItem.body.kind === 'tool-call' && legacyItem.body.output) {
    legacyItem.body.output.head = `${text.slice(0, 512)}\n…\n${text.slice(-512)}`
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
        ...legacyItem,
        itemId: `tool-${i}`,
        sequence: i,
        observedAt: i,
        body: { ...legacyItem.body, callId: `tool-${i}` }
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
})

describe('stored-output v2 compaction slice cost contract', () => {
  it('bounds one slice to O(1) rows with zero blob decompressions at N (400) and 10N (4,000)', () => {
    const results: { count: number; cursor: number; stripped: number; decompressions: number }[] =
      []
    for (const count of [400, 4_000]) {
      const db = seedLegacyPreviewRows(count)
      try {
        decompressCalls.count = 0
        const page = runJournalTransaction(db, () => compactJournalStoredOutputPage(db, true))
        const cursor = Number(
          db
            .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
            .get(JOURNAL_STORED_OUTPUT_CURSOR)!.value
        )
        const stripped = Number(
          db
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
        expect(decompressCalls.count).toBe(0)
        results.push({ count, cursor, stripped, decompressions: decompressCalls.count })
      } finally {
        db.close()
      }
    }
    // 10x table growth does not increase work done per slice.
    expect(results[1]!.stripped).toBeLessThanOrEqual(32)
    expect(results[1]!.cursor).toBeLessThanOrEqual(512)
  })
})
