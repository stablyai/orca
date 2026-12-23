import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import {
  ORCA_JOURNAL_DISCOVERY_PAGE_SIZE,
  readOrcaJournalDiscoveryRows
} from './session-scanner-orca-journal-sqlite-dispatch'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedMultiPageJournal(dbPath: string, totalChats: number): void {
  const db = new Database(dbPath)
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insertRecord = db.prepare(
      'INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)'
    )
    const insertState = db.prepare(
      `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    const insertItem = db.prepare(
      `INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
        owner_fence, hidden, root, kind, message_role, context_clear, payload_json
      ) VALUES (?, ?, ?, ?, 1, ?, 0, 1, 0, 1, ?, ?, ?, '{}')`
    )
    const insertMeta = db.prepare('INSERT INTO agent_session_store_meta(key, value) VALUES (?, ?)')
    const base = agentSessionRecordFixture()

    db.exec('BEGIN')
    for (let i = 0; i < totalChats; i++) {
      const sessionId = `session-${String(i).padStart(4, '0')}`
      const remote = i % 17 === 0
      const forgotten = i % 19 === 0
      const empty = i % 23 === 0
      const cleared = i % 29 === 0
      const record = {
        ...base,
        sessionId,
        provider: i % 2 === 0 ? 'devin' : 'cursor',
        createdAt: 1_775_000_000_000 + i,
        updatedAt: 1_775_000_100_000 + i,
        location: {
          executionHostId: remote ? 'ssh:remote' : 'local',
          wslDistro: null,
          workspaceId: `/repo/ws-${i}`,
          workspaceKind: 'git-worktree'
        }
      }
      insertRecord.run(sessionId, JSON.stringify(record))
      insertState.run(sessionId, `/repo/ws-${i}`, 'epoch-1', empty ? 0 : 2, 1_775_000_200_000 + i)
      if (forgotten) {
        insertMeta.run(`journal.forgotten-chat:${sessionId}`, '{}')
      }
      if (!empty) {
        insertItem.run(sessionId, 'epoch-1', `m1-${i}`, 1, 1, 'message', 'user', 0)
        if (cleared) {
          insertItem.run(sessionId, 'epoch-1', `cc-${i}`, 2, 2, 'context-clear', null, 1)
        }
      }
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

describe('readOrcaJournalDiscoveryRows keyset paging', () => {
  it('pages across more than 256 chats and matches an unbounded single-page scan', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-page-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, ORCA_JOURNAL_DISCOVERY_PAGE_SIZE + 80)

    const defaultSnapshots: number[] = []
    const defaultPaged = readOrcaJournalDiscoveryRows({
      dbPath,
      onSnapshot: (ms) => defaultSnapshots.push(ms)
    })

    const smallSnapshots: number[] = []
    const smallPaged = readOrcaJournalDiscoveryRows({
      dbPath,
      pageSize: 37,
      onSnapshot: (ms) => smallSnapshots.push(ms)
    })

    const unbounded = readOrcaJournalDiscoveryRows({
      dbPath,
      pageSize: 10_000
    })

    expect(defaultPaged.issues).toEqual([])
    expect(defaultPaged.rows.length).toBeGreaterThan(ORCA_JOURNAL_DISCOVERY_PAGE_SIZE)
    expect(defaultSnapshots.length).toBeGreaterThan(1)
    expect(smallSnapshots.length).toBeGreaterThan(defaultSnapshots.length)
    expect(defaultPaged.rows).toEqual(unbounded.rows)
    expect(smallPaged.rows).toEqual(unbounded.rows)
  })

  it('uses the partial journal_chat_ready index without a temp sort', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-plan-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, 10)
    const db = new Database(dbPath, { readonly: true })
    try {
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT r.session_id
           FROM agent_session_records AS r
           JOIN journal_chat_state AS c ON c.session_id = r.session_id
           WHERE c.session_id > ?
             AND c.epoch IS NOT NULL
             AND c.last_sequence > 0
             AND json_valid(r.record_json)
           ORDER BY c.session_id
           LIMIT ?`
        )
        .all('', ORCA_JOURNAL_DISCOVERY_PAGE_SIZE)
        .map((row) => String(row.detail))
      expect(plan.some((line) => line.includes('USING INDEX journal_chat_ready'))).toBe(true)
      expect(plan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)
    } finally {
      db.close()
    }
  })
})
