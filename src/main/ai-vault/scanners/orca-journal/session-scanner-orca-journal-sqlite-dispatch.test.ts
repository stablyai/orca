import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import Database from '../../../sqlite/sync-database'
import { buildJournalDeferredIndexes } from '../../../native-chat/agent-session-journal/database/journal-deferred-indexes'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalLookupIndexes } from '../../../native-chat/agent-session-journal/database/journal-submission-window-indexes'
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
  it('pages across multiple discovery pages and matches an unbounded single-page scan', () => {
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

  it('uses journal_items_send_place on upgraded DBs and journal_items_root_chat_message once deferred indexes build', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-journal-discover-plan-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'agent-session-domain.db')
    seedMultiPageJournal(dbPath, 40)

    const captureDiscoveryPlan = (): string => {
      const prepare = vi.spyOn(Database.prototype, 'prepare')
      let queries: string[] = []
      try {
        readOrcaJournalDiscoveryRows({ dbPath })
        queries = prepare.mock.calls
          .map(([sql]) => sql)
          .filter((sql) => sql.includes('FROM agent_session_records'))
      } finally {
        prepare.mockRestore()
      }
      expect(queries).toHaveLength(1)
      const inspect = new Database(dbPath, { readonly: true })
      try {
        const plan = inspect
          .prepare(`EXPLAIN QUERY PLAN ${queries[0]}`)
          .all('', LOCAL_EXECUTION_HOST_ID, ORCA_JOURNAL_DISCOVERY_PAGE_SIZE)
        return plan.map((row) => String(row.detail)).join('\n')
      } finally {
        inspect.close()
      }
    }

    const upgraded = new Database(dbPath)
    try {
      ensureJournalLookupIndexes(upgraded, false)
      // Add tool-call-only and subagent-only chats to prove they stay excluded under both plans.
      const base = agentSessionRecordFixture()
      const addSession = (
        sessionId: string,
        item: { root: number; kind: string; role: string | null }
      ) => {
        upgraded
          .prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)')
          .run(
            sessionId,
            JSON.stringify({
              ...base,
              sessionId,
              provider: 'devin',
              location: {
                executionHostId: 'local',
                wslDistro: null,
                workspaceId: '/repo/ws-extra',
                workspaceKind: 'git-worktree'
              }
            })
          )
        upgraded
          .prepare(
            'INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at) VALUES (?, ?, ?, 2, 1, 1000)'
          )
          .run(sessionId, '/repo/ws-extra', 'epoch-1')
        upgraded
          .prepare(
            `INSERT INTO journal_items(
              session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
              owner_fence, hidden, root, kind, message_role, context_clear, payload_json
            ) VALUES (?, 'epoch-1', 'i1', 1, 1, 1, 0, 1, 0, ?, ?, ?, 0, '{}')`
          )
          .run(sessionId, item.root, item.kind, item.role)
      }
      addSession('session-extra-tool-only', { root: 1, kind: 'tool-call', role: null })
      addSession('session-extra-subagent-only', { root: 0, kind: 'message', role: 'user' })
      // Malformed record_json must be skipped cleanly without throwing in json_extract.
      upgraded
        .prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)')
        .run('session-extra-malformed', '{broken json')
      upgraded
        .prepare(
          'INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at) VALUES (?, ?, ?, 2, 1, 1000)'
        )
        .run('session-extra-malformed', '/repo/ws-extra', 'epoch-1')
      // Mirror v1->v2 upgrade statistics captured BEFORE deferred indexes exist.
      upgraded.exec('PRAGMA analysis_limit = 400; PRAGMA optimize = 0x10002;')
    } finally {
      upgraded.close()
    }
    expect(captureDiscoveryPlan()).toContain('journal_items_send_place')
    const upgradedRows = readOrcaJournalDiscoveryRows({ dbPath }).rows.map((r) => r.sessionId)
    expect(upgradedRows).not.toContain('session-extra-tool-only')
    expect(upgradedRows).not.toContain('session-extra-subagent-only')
    expect(upgradedRows).not.toContain('session-extra-malformed')

    const withDeferred = new Database(dbPath)
    try {
      expect(buildJournalDeferredIndexes(withDeferred)).toBe(true)
    } finally {
      withDeferred.close()
    }
    // Even with stale sqlite_stat1 (no post-build ANALYZE), discovery must pin the deferred index.
    expect(captureDiscoveryPlan()).toContain('journal_items_root_chat_message')
    expect(readOrcaJournalDiscoveryRows({ dbPath }).rows.map((r) => r.sessionId)).toEqual(
      upgradedRows
    )
  })
})
