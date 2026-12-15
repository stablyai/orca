import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { openSessionSearchDatabase } from '../../../ai-vault-search/storage/session-search-schema'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-context-clear.test.ts
import { readTopoJournalDiscoveryRows } from './session-scanner-topo-journal-sqlite-dispatch'
import {
  captureTopoJournalSqliteSession,
  parseTopoJournalSqliteSession
} from './session-scanner-topo-journal-sqlite-read'
=======
import { readOrcaJournalDiscoveryRows } from './session-scanner-orca-journal-sqlite-dispatch'
import { captureOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-capture'
import { parseOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-read'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-context-clear.test.ts

// What /resume lists for a chat cleared with /new: only turns after the divider, none while none followed it.

type SeedMessage = { itemId: string; sequence: number; role: 'user' | 'assistant'; text: string }

function createJournalDb(dbPath: string): void {
  const db = new Database(dbPath)
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
  } finally {
    db.close()
  }
}

function seedChat(args: {
  dbPath: string
  sessionId: string
  workspacePath: string
  messages: readonly SeedMessage[]
  contextClearSequence?: number
  lastActivityAt: number
}): void {
  const db = new Database(args.dbPath)
  try {
    const record = {
      ...agentSessionRecordFixture(),
      sessionId: args.sessionId,
      provider: 'devin',
      createdAt: 1_775_000_000_000,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: `repo-1::${args.workspacePath}`,
        workspaceKind: 'git-worktree'
      },
      launchDirectory: args.workspacePath
    }
    db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
      args.sessionId,
      JSON.stringify(record)
    )
    db.prepare(
      `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, 'epoch-1', ?, 1, ?)`
    ).run(args.sessionId, record.location.workspaceId, args.lastActivityAt, args.lastActivityAt)
    for (const message of args.messages) {
      db.prepare(
        `INSERT INTO journal_items(
           session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
           owner_fence, hidden, root, kind, message_role, payload_json
         ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 'message', ?, ?)`
      ).run(
        args.sessionId,
        message.itemId,
        message.sequence,
        message.sequence,
        message.role,
        JSON.stringify({
          itemId: message.itemId,
          revision: 1,
          sequence: message.sequence,
          observedAt: args.lastActivityAt,
          body: {
            kind: 'message',
            role: message.role,
            blocks: [{ type: 'text', text: message.text }]
          }
        })
      )
    }
    if (args.contextClearSequence !== undefined) {
      const clear = args.contextClearSequence
      insertDivider(db, args, { itemId: 'clear-1', epoch: 'epoch-1', sequence: clear, hidden: 0 })
      // Controls: neither a hidden nor a retired-epoch divider may hide the current context's turns.
      insertDivider(db, args, {
        itemId: 'clear-hidden',
        epoch: 'epoch-1',
        sequence: clear + 100,
        hidden: 1
      })
      insertDivider(db, args, {
        itemId: 'clear-old-epoch',
        epoch: 'epoch-0',
        sequence: clear + 200,
        hidden: 0
      })
    }
  } finally {
    db.close()
  }
}

function insertDivider(
  db: Database,
  args: { sessionId: string; lastActivityAt: number },
  divider: { itemId: string; epoch: string; sequence: number; hidden: 0 | 1 }
): void {
  db.prepare(
    `INSERT INTO journal_items(
       session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
       owner_fence, hidden, root, kind, context_clear, payload_json
     ) VALUES (?, ?, ?, ?, 1, ?, 0, 1, ?, 1, 'status', 1, ?)`
  ).run(
    args.sessionId,
    divider.epoch,
    divider.itemId,
    divider.sequence,
    divider.sequence,
    divider.hidden,
    JSON.stringify({
      itemId: divider.itemId,
      revision: 1,
      sequence: divider.sequence,
      observedAt: args.lastActivityAt,
      body: {
        kind: 'status',
        text: 'Context cleared',
        presentation: 'context-cleared',
        contextClear: { operationId: `op-${divider.itemId}`, afterFence: 1 }
      }
    })
  )
}

describe('a Topo chat cleared with /new', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'topo-journal-context-clear-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('lists only the turns after the divider, and lists nothing while no turn followed it', () => {
    const dbPath = join(root, 'agent-sessions.sqlite')
    createJournalDb(dbPath)
    const read = (sessionId: string) =>
      parseTopoJournalSqliteSession({ dbPath, topoSessionId: sessionId, platform: 'win32' })

    seedChat({
      dbPath,
      sessionId: 'topo-clear-empty',
      workspacePath: join(root, 'ws'),
      lastActivityAt: 1_775_000_300_000,
      contextClearSequence: 4,
      messages: [
        { itemId: 'o1', sequence: 1, role: 'user', text: 'Old question before the clear' },
        { itemId: 'o2', sequence: 2, role: 'assistant', text: 'Old answer before the clear' }
      ]
    })
    seedChat({
      dbPath,
      sessionId: 'topo-clear-then-turn',
      workspacePath: join(root, 'ws'),
      lastActivityAt: 1_775_000_310_000,
      contextClearSequence: 4,
      messages: [
        { itemId: 'n1', sequence: 1, role: 'user', text: 'Old question before the clear' },
        { itemId: 'n2', sequence: 2, role: 'assistant', text: 'Old answer before the clear' },
        { itemId: 'n3', sequence: 5, role: 'user', text: 'Fresh question after the clear' },
        { itemId: 'n4', sequence: 6, role: 'assistant', text: 'Fresh answer after the clear' }
      ]
    })

    seedChat({
      dbPath,
      sessionId: 'topo-no-divider-zero',
      workspacePath: join(root, 'ws'),
      lastActivityAt: 1_775_000_290_000,
      messages: [{ itemId: 'z0', sequence: 0, role: 'user', text: 'Zero-sequence turn' }]
    })

    expect(
      readTopoJournalDiscoveryRows({ dbPath })
        .rows.map((row) => row.sessionId)
        .sort()
    ).toEqual(['topo-clear-then-turn', 'topo-no-divider-zero'])

    expect(read('topo-clear-empty')).toBeNull()
    expect(read('topo-no-divider-zero')?.title).toBe('Zero-sequence turn')

    const cleared = read('topo-clear-then-turn')
    expect(cleared?.messageCount).toBe(2)
    expect(cleared?.title).toBe('Fresh question after the clear')
    expect(cleared?.previewMessages.map((message) => message.text)).toEqual([
      'Fresh question after the clear',
      'Fresh answer after the clear'
    ])
    const captured = captureTopoJournalSqliteSession({
      dbPath,
      topoSessionId: 'topo-clear-then-turn',
      platform: 'win32'
    })
    expect(captured.session?.messageCount).toBe(2)
    expect(captured.messages.map((message) => message.text)).toEqual([
      'Fresh question after the clear',
      'Fresh answer after the clear'
    ])
  })

  it('repairs persisted parse-cache and search-index cursors for Topo journal rows once on upgrade', () => {
    const journalPath = `${join(root, 'agent-sessions.sqlite')}#topo-journal:topo-clear-then-turn`
    const nativePath = join(root, 'native-session.jsonl')

    const cachePath = join(root, 'parse-cache.sqlite')
    const initialCache = new SessionParseCacheDatabase(cachePath)
    initialCache.close()
    const cacheDb = new Database(cachePath)
    try {
      cacheDb
        .prepare(
          `INSERT INTO rows(path, mtime_ms, size_bytes, platform, sidecar, session, skipped_records, seen_at)
           VALUES (?, 1, 1, 'linux', NULL, '{}', '[]', 1), (?, 1, 1, 'linux', NULL, '{}', '[]', 1)`
        )
        .run(journalPath, nativePath)
      cacheDb
        .prepare("DELETE FROM meta WHERE key = 'topo_journal_context_clear_rows_version'")
        .run()
    } finally {
      cacheDb.close()
    }
    const repairedCache = new SessionParseCacheDatabase(cachePath)
    repairedCache.close()
    const checkCacheDb = new Database(cachePath, { readonly: true })
    try {
      expect(checkCacheDb.prepare('SELECT path FROM rows ORDER BY path').all()).toEqual([
        { path: nativePath }
      ])
    } finally {
      checkCacheDb.close()
    }

    const searchPath = join(root, 'search-index.sqlite')
    const initialSearch = openSessionSearchDatabase(searchPath)
    try {
      initialSearch
        .prepare(
          `INSERT INTO sessions(id, agent, session_id, file_path, title, message_count, resume_command)
           VALUES (1, 'devin', 's1', ?, 'Old', 2, ''), (2, 'claude', 's2', ?, 'Keep', 2, '')`
        )
        .run(journalPath, nativePath)
      initialSearch
        .prepare(
          `INSERT INTO files(path, mtime_ms, size_bytes, byte_offset, session_row_id, state)
           VALUES (?, 1, 10, 10, 1, 'current'), (?, 1, 10, 10, 2, 'current')`
        )
        .run(journalPath, nativePath)
      initialSearch
        .prepare("DELETE FROM meta WHERE key = 'topo_journal_context_clear_files_version'")
        .run()
    } finally {
      initialSearch.close()
    }
    const repairedSearch = openSessionSearchDatabase(searchPath)
    try {
      expect(
        repairedSearch.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()
      ).toEqual(
        [
          { path: journalPath, byte_offset: -1 },
          { path: nativePath, byte_offset: 10 }
        ].sort((a, b) => a.path.localeCompare(b.path))
      )
    } finally {
      repairedSearch.close()
    }
  })
})
