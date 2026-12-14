import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../../ai-vault-search/worker/session-search-worker.test-fixture'

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
import { captureOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-capture'
import { parseOrcaJournalSessionViaWorker } from './session-scanner-orca-journal-worker'
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'

import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { SessionSearchWorkerStore } from '../../../ai-vault-search/worker/session-search-worker-store'
import {
  getSessionParseCacheEntry,
  resetSessionParseCacheForTests
} from '../../parse-cache/session-parse-cache-store'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { asRecord } from '../../parsing/session-record-fields'

type MessageRowSpec = {
  itemId: string
  sequence: number
  role: 'user' | 'assistant'
  text: string
  revision?: number
  tailText?: string
  tailSeq?: number
  epoch?: string
}

function withDb<T>(dbPath: string, fn: (db: Database) => T, readonly = false): T {
  const db = new Database(dbPath, readonly ? { readonly: true } : undefined)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

function insertMessage(db: Database, sessionId: string, msg: MessageRowSpec): void {
  const epoch = msg.epoch ?? 'epoch-1'
  const revision = msg.revision ?? 1
  const payload = {
    itemId: msg.itemId,
    revision,
    sequence: msg.sequence,
    observedAt: 1_775_000_100_000 + msg.sequence * 1000,
    body: { kind: 'message', role: msg.role, blocks: [{ type: 'text', text: msg.text }] }
  }
  db.prepare(
    `INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
       owner_fence, hidden, root, kind, message_role, payload_json
     ) VALUES (?, ?, ?, ?, ?, ?, 0, 1, 0, 1, 'message', ?, ?)`
  ).run(
    sessionId,
    epoch,
    msg.itemId,
    msg.sequence,
    msg.tailSeq ?? revision,
    msg.sequence,
    msg.role,
    JSON.stringify(payload)
  )
  if (msg.tailText !== undefined) {
    db.prepare(
      `INSERT INTO journal_text_tail(
         session_id, epoch, item_id, seq, text, saved_chars, folded_chars, saved_hash, skeleton
       ) VALUES (?, ?, ?, ?, ?, 0, 0, '', '')`
    ).run(sessionId, epoch, msg.itemId, msg.tailSeq ?? revision + 1, msg.tailText)
  }
}

function insertRunningTurn(db: Database, sessionId: string, sequence: number): void {
  db.prepare(
    `INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
       owner_fence, hidden, root, turn_marker, kind, lifecycle_state, payload_json
     ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 1, 'turn', 'running', '{}')`
  ).run(sessionId, `turn-${sequence}`, sequence, sequence)
}

function seedChat(args: {
  dbPath: string
  sessionId: string
  workspacePath: string
  lastSequence: number
  lastActivityAt: number
  messages: readonly MessageRowSpec[]
  untitled?: boolean
}): void {
  const base = agentSessionRecordFixture()
  const record = {
    ...base,
    sessionId: args.sessionId,
    provider: 'devin' as const,
    createdAt: 1_775_000_000_000,
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: `repo-inc::${args.workspacePath}`,
      workspaceKind: 'git-worktree' as const
    },
    launchDirectory: args.workspacePath,
    conversationName: args.untitled ? undefined : 'Long-lived bot chat',
    providerHandleChain: [
      {
        ...base.providerHandleChain[0]!,
        linkId: `link-${args.sessionId}`,
        handle: {
          transport: 'acp' as const,
          agent: 'devin' as const,
          nativeId: `native-${args.sessionId}`
        }
      }
    ]
  }
  withDb(args.dbPath, (db) => {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    ensureJournalTextTailTable(db)
    db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
      args.sessionId,
      JSON.stringify(record)
    )
    db.prepare(
      `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, 'epoch-1', ?, 1, ?)`
    ).run(args.sessionId, record.location.workspaceId, args.lastSequence, args.lastActivityAt)
    for (const message of args.messages) {
      insertMessage(db, args.sessionId, message)
    }
  })
}

function indexMetrics(indexDbPath: string, journalPath: string) {
  return withDb(
    indexDbPath,
    (db) => {
      const fileRow = db
        .prepare(
          'SELECT byte_offset, size_bytes, session_row_id, prefix_hash FROM files WHERE path = ?'
        )
        .get(journalPath)
      const msgStats = db
        .prepare('SELECT COUNT(*) AS count, COALESCE(MAX(id), 0) AS maxId FROM messages')
        .get()
      const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'sessions'").get()
      const sessionRowId =
        typeof fileRow?.session_row_id === 'number' ? fileRow.session_row_id : null
      const sessionRow =
        sessionRowId !== null
          ? db.prepare('SELECT message_count, title FROM sessions WHERE id = ?').get(sessionRowId)
          : undefined
      return {
        byteOffset: typeof fileRow?.byte_offset === 'number' ? fileRow.byte_offset : null,
        sessionRowId,
        prefixHash: typeof fileRow?.prefix_hash === 'string' ? fileRow.prefix_hash : null,
        messageCount: Number(msgStats?.count ?? 0),
        maxMessageId: Number(msgStats?.maxId ?? 0),
        sessionSequence: Number(seqRow?.seq ?? 0),
        sessionMessageCount:
          typeof sessionRow?.message_count === 'number' ? sessionRow.message_count : null,
        sessionTitle: typeof sessionRow?.title === 'string' ? sessionRow.title : null
      }
    },
    true
  )
}

function searchQuery(indexDbPath: string, query: string): string[] {
  return withDb(
    indexDbPath,
    (db) => new SessionSearchEngine(db).search({ query }).hits.map((hit) => hit.sessionId),
    true
  )
}

type IndexStore = SessionSearchStore | SessionSearchWorkerStore

const runPass = (store: IndexStore, roots: ReturnType<typeof isolatedScanRoots>, full: boolean) =>
  runSessionSearchPass({
    store,
    roots,
    full,
    recentPerAgent: Number.POSITIVE_INFINITY,
    listings: new SessionSearchDirectoryListings()
  })

describe('Orca journal incremental search indexing', () => {
  let root = ''

  beforeEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    root = await mkdtemp(join(tmpdir(), 'orca-journal-incremental-'))
  })

  afterEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  it('indexes the first live turn immediately when there is no settled history', () => {
    const dbPath = isolatedScanRoots(root).orcaJournalDbPath
    const sessionId = 'first-live-turn'
    seedChat({
      dbPath,
      sessionId,
      workspacePath: join(root, 'ws-first'),
      lastSequence: 3,
      lastActivityAt: 1_775_000_110_000,
      messages: [
        { itemId: 'q', sequence: 2, role: 'user', text: 'firstprompt' },
        { itemId: 'a', sequence: 3, role: 'assistant', text: 'firstanswer' }
      ]
    })
    withDb(dbPath, (db) => insertRunningTurn(db, sessionId, 1))
    const captured = captureOrcaJournalSqliteSession({
      dbPath,
      orcaSessionId: sessionId,
      platform: process.platform
    })
    expect(captured.committedSequence).toBe(3)
    expect(captured.messages.map((m) => m.text)).toEqual(['firstprompt', 'firstanswer'])
  })

  it('keeps settled history in place through revisions of the current streaming turn', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'growing-journal-tail'
    const indexDbPath = join(root, 'growing-search.sqlite')
    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-stream'),
      lastSequence: 2,
      lastActivityAt: 1_775_000_110_000,
      messages: [
        { itemId: 'past-q', sequence: 1, role: 'user', text: 'knownprefix' },
        { itemId: 'past-a', sequence: 2, role: 'assistant', text: 'settledresponse' }
      ]
    })
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      const initial = indexMetrics(indexDbPath, journalPath)
      withDb(roots.orcaJournalDbPath, (db) => {
        insertRunningTurn(db, sessionId, 3) // A stale marker must not pin the next turn.
        insertRunningTurn(db, sessionId, 4)
        insertMessage(db, sessionId, {
          itemId: 'live-q',
          sequence: 5,
          role: 'user',
          text: 'newprompt'
        })
        insertMessage(db, sessionId, {
          itemId: 'live-a',
          sequence: 6,
          role: 'assistant',
          text: 'liveanswer',
          tailText: ' stageone',
          tailSeq: 6
        })
      })
      const duringSnapshots = []
      for (const [sequence, stage] of [
        [7, ' stagetwo'],
        [8, ' finalanswer']
      ] as const) {
        withDb(roots.orcaJournalDbPath, (db) => {
          db.prepare(
            "UPDATE journal_text_tail SET seq = ?, text = ? WHERE session_id = ? AND item_id = 'live-a'"
          ).run(sequence, stage, sessionId)
          db.prepare(
            'UPDATE journal_chat_state SET last_sequence = ?, last_activity_at = ? WHERE session_id = ?'
          ).run(sequence, 1_775_000_110_000 + sequence * 1000, sessionId)
        })
        await runPass(store, roots, false)
        const during = indexMetrics(indexDbPath, journalPath)
        duringSnapshots.push([during.sessionRowId, during.maxMessageId])
        expect(searchQuery(indexDbPath, 'settledresponse')).toEqual([`native-${sessionId}`])
      }
      expect(duringSnapshots).toEqual([
        [initial.sessionRowId, initial.maxMessageId],
        [initial.sessionRowId, initial.maxMessageId]
      ])
      expect(indexMetrics(indexDbPath, journalPath)).toMatchObject({
        byteOffset: 3,
        sessionMessageCount: 2,
        prefixHash: initial.prefixHash
      })
      expect(searchQuery(indexDbPath, 'finalanswer')).toEqual([])
      const history = getSessionParseCacheEntry(journalPath)?.session
      expect(history?.messageCount).toBe(4)
      expect(history?.previewMessages.at(-1)?.text).toContain('finalanswer')
      expect(history).toEqual(
        await parseOrcaJournalSessionViaWorker({
          dbPath: roots.orcaJournalDbPath,
          orcaSessionId: sessionId,
          platform: process.platform
        })
      )
      withDb(roots.orcaJournalDbPath, (db) => {
        db.prepare(
          "UPDATE journal_items SET lifecycle_state = 'completed' WHERE session_id = ? AND item_id = 'turn-4'"
        ).run(sessionId)
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 9, last_activity_at = ? WHERE session_id = ?'
        ).run(1_775_000_119_000, sessionId)
      })
      await runPass(store, roots, false)
      expect(indexMetrics(indexDbPath, journalPath)).toMatchObject({
        sessionRowId: initial.sessionRowId,
        messageCount: 4,
        byteOffset: 9
      })
      expect(searchQuery(indexDbPath, 'finalanswer')).toEqual([`native-${sessionId}`])
    } finally {
      store.close()
    }
  })

  it('appends new turns in place without replacing existing rows, including across parse-cache resets', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-long-chat-1'
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-append'),
      lastSequence: 10,
      lastActivityAt: 1_775_000_110_000,
      messages: Array.from({ length: 10 }, (_, idx) => ({
        itemId: `m-${idx + 1}`,
        sequence: idx + 1,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        text: `histturn${idx + 1}`
      }))
    })

    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    const indexDbPath = join(root, 'search-append.sqlite')
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      const initial = indexMetrics(indexDbPath, journalPath)
      expect(initial.sessionRowId).toBe(1)
      expect(initial.sessionSequence).toBe(1)
      expect(initial.messageCount).toBe(10)
      expect(initial.maxMessageId).toBe(10)
      expect(initial.byteOffset).toBe(10)
      expect(initial.prefixHash).toBeTruthy()

      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, {
          itemId: 'm-11',
          sequence: 11,
          role: 'user',
          text: 'incalpha'
        })
        insertMessage(db, sessionId, {
          itemId: 'm-12',
          sequence: 12,
          role: 'assistant',
          text: 'incbeta'
        })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 12, last_activity_at = 1775000200000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const afterFirst = indexMetrics(indexDbPath, journalPath)
      expect(afterFirst.sessionRowId).toBe(1)
      expect(afterFirst.sessionSequence).toBe(1)
      expect(afterFirst.messageCount).toBe(12)
      expect(afterFirst.maxMessageId).toBe(12)
      expect(afterFirst.sessionMessageCount).toBe(12)
      expect(afterFirst.byteOffset).toBe(12)
      expect(afterFirst.prefixHash).not.toBe(initial.prefixHash)

      // Simulate restart by dropping the in-memory parse cache.
      resetSessionParseCacheForTests()
      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, {
          itemId: 'm-13',
          sequence: 13,
          role: 'user',
          text: 'incgamma'
        })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 13, last_activity_at = 1775000300000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const afterRestart = indexMetrics(indexDbPath, journalPath)
      expect(afterRestart.sessionRowId).toBe(1)
      expect(afterRestart.sessionSequence).toBe(1)
      expect(afterRestart.messageCount).toBe(13)
      expect(afterRestart.maxMessageId).toBe(13)
      expect(afterRestart.byteOffset).toBe(13)
      expect(searchQuery(indexDbPath, 'histturn1')).toEqual([`native-${sessionId}`])
      expect(searchQuery(indexDbPath, 'incbeta')).toEqual([`native-${sessionId}`])
      expect(searchQuery(indexDbPath, 'incgamma')).toEqual([`native-${sessionId}`])
    } finally {
      store.close()
    }
  })

  it('titles an untitled chat from its first titleable prompt on both replace and append', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-untitled-chat'
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-untitled'),
      lastSequence: 3,
      lastActivityAt: 1_775_000_110_000,
      untitled: true,
      messages: [
        {
          itemId: 'n-1',
          sequence: 1,
          role: 'user',
          text: '# AGENTS.md instructions\nfollow rules'
        },
        { itemId: 'n-2', sequence: 2, role: 'user', text: 'fix the flaky upload' },
        { itemId: 'n-3', sequence: 3, role: 'assistant', text: 'looking now' }
      ]
    })

    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    const indexDbPath = join(root, 'search-untitled.sqlite')
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      expect(indexMetrics(indexDbPath, journalPath).sessionTitle).toBe('fix the flaky upload')

      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, { itemId: 'n-4', sequence: 4, role: 'user', text: 'thanks' })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 4, last_activity_at = 1775000200000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const appended = indexMetrics(indexDbPath, journalPath)
      expect(appended.sessionRowId).toBe(1)
      expect(appended.maxMessageId).toBe(4)
      expect(appended.sessionTitle).toBe('fix the flaky upload')
    } finally {
      store.close()
    }
  })

  it('keeps incremental append when an indexed text tail is folded at the same revision', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-fold-chat'
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-fold'),
      lastSequence: 5,
      lastActivityAt: 1_775_000_110_000,
      messages: [
        { itemId: 'f-1', sequence: 1, role: 'user', text: 'foldquestion' },
        {
          itemId: 'f-2',
          sequence: 2,
          role: 'assistant',
          text: 'foldhead ',
          revision: 1,
          tailText: 'foldtail',
          tailSeq: 5
        }
      ]
    })

    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    const indexDbPath = join(root, 'search-fold.sqlite')
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      withDb(roots.orcaJournalDbPath, (db) => {
        db.prepare(
          `UPDATE journal_items SET payload_json = ?, revision = 5
           WHERE session_id = ? AND epoch = 'epoch-1' AND item_id = 'f-2'`
        ).run(
          JSON.stringify({
            itemId: 'f-2',
            revision: 5,
            sequence: 2,
            observedAt: 1_775_000_102_000,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'foldhead foldtail' }]
            }
          }),
          sessionId
        )
        insertMessage(db, sessionId, {
          itemId: 'f-3',
          sequence: 6,
          role: 'user',
          text: 'afterfold'
        })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 6, last_activity_at = 1775000200000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const afterFold = indexMetrics(indexDbPath, journalPath)
      expect(afterFold.sessionRowId).toBe(1)
      expect(afterFold.sessionSequence).toBe(1)
      expect(afterFold.messageCount).toBe(3)
      expect(afterFold.maxMessageId).toBe(3)
      expect(searchQuery(indexDbPath, 'foldtail')).toEqual([`native-${sessionId}`])
      expect(searchQuery(indexDbPath, 'afterfold')).toEqual([`native-${sessionId}`])
    } finally {
      store.close()
    }
  })

  it('falls back to full replacement on in-place edits, deletions, /clear, and epoch changes', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-fallback-chat'
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-fallback'),
      lastSequence: 2,
      lastActivityAt: 1_775_000_110_000,
      messages: [
        { itemId: 'fb-1', sequence: 1, role: 'user', text: 'zephyrword' },
        { itemId: 'fb-2', sequence: 2, role: 'assistant', text: 'amberword' }
      ]
    })

    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    const indexDbPath = join(root, 'search-fallback.sqlite')
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      const v1 = indexMetrics(indexDbPath, journalPath)
      expect(v1.sessionRowId).toBe(1)

      // 1) In-place edit (revision 1 -> 2).
      withDb(roots.orcaJournalDbPath, (db) => {
        db.prepare(
          `UPDATE journal_items SET payload_json = ?, revision = 2
           WHERE session_id = ? AND epoch = 'epoch-1' AND item_id = 'fb-2'`
        ).run(
          JSON.stringify({
            itemId: 'fb-2',
            revision: 2,
            sequence: 2,
            observedAt: 1_775_000_102_000,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'cobaltword' }]
            }
          }),
          sessionId
        )
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 3, last_activity_at = 1775000200000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const v2 = indexMetrics(indexDbPath, journalPath)
      expect(v2.sessionRowId).toBeGreaterThan(v1.sessionRowId!)
      expect(searchQuery(indexDbPath, 'amberword')).toEqual([])
      expect(searchQuery(indexDbPath, 'cobaltword')).toEqual([`native-${sessionId}`])

      // 2) Delete an earlier message (rewind/tombstone).
      withDb(roots.orcaJournalDbPath, (db) => {
        db.prepare(
          "DELETE FROM journal_items WHERE session_id = ? AND epoch = 'epoch-1' AND item_id = 'fb-2'"
        ).run(sessionId)
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 4, last_activity_at = 1775000300000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const v3 = indexMetrics(indexDbPath, journalPath)
      expect(v3.sessionRowId).toBeGreaterThan(v2.sessionRowId!)
      expect(searchQuery(indexDbPath, 'cobaltword')).toEqual([])
      expect(searchQuery(indexDbPath, 'zephyrword')).toEqual([`native-${sessionId}`])

      // 3) Insert a /clear divider + post-clear message.
      withDb(roots.orcaJournalDbPath, (db) => {
        db.prepare(
          `INSERT INTO journal_items(
             session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
             owner_fence, hidden, root, kind, context_clear, payload_json
           ) VALUES (?, 'epoch-1', 'clear-1', 5, 1, 5, 0, 1, 0, 1, 'status', 1, '{}')`
        ).run(sessionId)
        insertMessage(db, sessionId, {
          itemId: 'fb-3',
          sequence: 6,
          role: 'user',
          text: 'quartzword'
        })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 6, last_activity_at = 1775000400000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const v4 = indexMetrics(indexDbPath, journalPath)
      expect(v4.sessionRowId).toBeGreaterThan(v3.sessionRowId!)
      expect(searchQuery(indexDbPath, 'zephyrword')).toEqual([])
      expect(searchQuery(indexDbPath, 'quartzword')).toEqual([`native-${sessionId}`])

      // 4) Epoch change (epoch-1 -> epoch-2).
      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, {
          itemId: 'fb-e2',
          sequence: 7,
          role: 'user',
          text: 'obsidianword',
          epoch: 'epoch-2'
        })
        db.prepare(
          "UPDATE journal_chat_state SET epoch = 'epoch-2', last_sequence = 7, last_activity_at = 1775000500000 WHERE session_id = ?"
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const v5 = indexMetrics(indexDbPath, journalPath)
      expect(v5.sessionRowId).toBeGreaterThan(v4.sessionRowId!)
      expect(searchQuery(indexDbPath, 'quartzword')).toEqual([])
      expect(searchQuery(indexDbPath, 'obsidianword')).toEqual([`native-${sessionId}`])
    } finally {
      store.close()
    }
  })

  it('upgrades NULL prefix_hash rows in one replace, then appends', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-upgrade-chat'
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-upgrade'),
      lastSequence: 2,
      lastActivityAt: 1_775_000_110_000,
      messages: [
        { itemId: 'u-1', sequence: 1, role: 'user', text: 'upfirst' },
        { itemId: 'u-2', sequence: 2, role: 'assistant', text: 'upsecond' }
      ]
    })

    const journalPath = buildOrcaJournalSessionPath(roots.orcaJournalDbPath, sessionId)
    const indexDbPath = join(root, 'search-upgrade.sqlite')
    const store = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    try {
      await runPass(store, roots, true)
      store.connection
        .prepare('UPDATE files SET prefix_hash = NULL WHERE path = ?')
        .run(journalPath)

      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, { itemId: 'u-3', sequence: 3, role: 'user', text: 'upthird' })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 3, last_activity_at = 1775000200000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const upgraded = indexMetrics(indexDbPath, journalPath)
      expect(upgraded.sessionRowId).toBe(2)
      expect(upgraded.prefixHash).toBeTruthy()

      withDb(roots.orcaJournalDbPath, (db) => {
        insertMessage(db, sessionId, {
          itemId: 'u-4',
          sequence: 4,
          role: 'assistant',
          text: 'upfourth'
        })
        db.prepare(
          'UPDATE journal_chat_state SET last_sequence = 4, last_activity_at = 1775000300000 WHERE session_id = ?'
        ).run(sessionId)
      })
      await runPass(store, roots, false)
      const appended = indexMetrics(indexDbPath, journalPath)
      expect(appended.sessionRowId).toBe(upgraded.sessionRowId)
      expect(appended.maxMessageId).toBe(upgraded.maxMessageId + 1)
    } finally {
      store.close()
    }
  })
})

const STORES: [string, (path: string) => Promise<IndexStore>][] = [
  ['direct store', async (path) => new SessionSearchStore(path)],
  [
    'worker store',
    async (path) => {
      const store = new SessionSearchWorkerStore(path, (error) => {
        throw error
      })
      await store.prepare()
      return store
    }
  ]
]

describe.each(STORES)('Orca journal search index writes (%s)', (_name, openStore) => {
  let root = ''

  beforeEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    root = await mkdtemp(join(tmpdir(), 'orca-journal-writes-'))
  })

  afterEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  it('inserts only the appended messages and deletes none', async () => {
    const roots = isolatedScanRoots(root)
    const sessionId = 'bot-write-count-chat'
    const message = (sequence: number): MessageRowSpec => ({
      itemId: `wc-${sequence}`,
      sequence,
      role: sequence % 2 === 1 ? 'user' : 'assistant',
      text: `writecount${sequence}`
    })
    seedChat({
      dbPath: roots.orcaJournalDbPath,
      sessionId,
      workspacePath: join(root, 'ws-write-count'),
      lastSequence: 20,
      lastActivityAt: 1_775_000_110_000,
      messages: Array.from({ length: 20 }, (_, at) => message(at + 1))
    })

    const indexDbPath = join(root, 'search-write-count.sqlite')
    const store = await openStore(indexDbPath)
    registerSessionSearchIndexConsumer(store)
    const index = new Database(indexDbPath)
    try {
      // Triggers count message row writes; row ids alone hide a delete-then-reinsert.
      index.exec(`
        CREATE TABLE row_writes(inserted INTEGER NOT NULL, deleted INTEGER NOT NULL);
        INSERT INTO row_writes VALUES (0, 0);
        CREATE TRIGGER count_inserts AFTER INSERT ON messages
          BEGIN UPDATE row_writes SET inserted = inserted + 1; END;
        CREATE TRIGGER count_deletes AFTER DELETE ON messages
          BEGIN UPDATE row_writes SET deleted = deleted + 1; END;
      `)
      const counts = index.prepare(
        `SELECT inserted, deleted, (SELECT COUNT(*) FROM messages
         JOIN sessions ON sessions.id = messages.session_row_id) AS live FROM row_writes`
      )
      const writes = () => {
        const row = asRecord(counts.get())
        return {
          inserted: Number(row?.inserted),
          deleted: Number(row?.deleted),
          live: Number(row?.live)
        }
      }
      const pass = async (full: boolean) => {
        await runPass(store, roots, full)
        if (store instanceof SessionSearchWorkerStore) {
          await store.flush()
        }
      }

      await pass(true)
      expect(writes()).toEqual({ inserted: 20, deleted: 0, live: 20 })

      for (let sequence = 21; sequence <= 25; sequence++) {
        withDb(roots.orcaJournalDbPath, (db) => {
          insertMessage(db, sessionId, message(sequence))
          db.prepare(
            'UPDATE journal_chat_state SET last_sequence = ?, last_activity_at = ? WHERE session_id = ?'
          ).run(sequence, 1_775_000_110_000 + sequence * 1000, sessionId)
        })
        await pass(false)
      }
      expect(writes()).toEqual({ inserted: 25, deleted: 0, live: 25 })
      expect(searchQuery(indexDbPath, 'writecount25')).toEqual([`native-${sessionId}`])
    } finally {
      index.close()
      store.close()
      await (store instanceof SessionSearchWorkerStore ? store.retired() : undefined)
    }
  })
})
