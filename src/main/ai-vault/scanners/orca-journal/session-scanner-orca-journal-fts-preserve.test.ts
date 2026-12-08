import { createRequire } from 'node:module'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as OrcaJournalWorker from './session-scanner-orca-journal-worker'

const workerClientHolder = vi.hoisted(
  (): { current: OrcaJournalWorker.OrcaJournalSqliteWorkerClient | null } => ({ current: null })
)

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcaJournalWorker>()
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const client = () => {
    workerClientHolder.current ??= new actual.OrcaJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'orca-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=orca-source']
        })
    })
    return workerClientHolder.current
  }
  return {
    ...actual,
    getOrcaJournalSqliteClient: async () => client(),
    discoverOrcaJournalRowsViaWorker: (
      args: Parameters<typeof actual.discoverOrcaJournalRowsViaWorker>[0]
    ) => client().discover(args),
    parseOrcaJournalSessionViaWorker: (
      args: Parameters<typeof actual.parseOrcaJournalSessionViaWorker>[0]
    ) => client().parse(args),
    captureOrcaJournalSessionViaWorker: (
      args: Parameters<typeof actual.captureOrcaJournalSessionViaWorker>[0]
    ) => client().capture(args)
  }
})

import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { sessionSearchEnumeratedContainers } from '../../../ai-vault-search/discovery/session-search-synthetic-sources'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { FakeSessionSearchClock } from '../../../ai-vault-search/indexing/session-search-indexer-test-fixture'
import { SessionSearchIndexer } from '../../../ai-vault-search/indexing/session-search-indexer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { SessionSearchDirectStore } from '../../../ai-vault-search/storage/session-search-direct-store'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { orcaJournalDiscoveries } from './session-scanner-orca-journal-sources'

function seedDevinSession(dbPath: string, workspaceDir: string, id = 1): void {
  const db = new Database(dbPath)
  try {
    if (id === 1) {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      ensureJournalTextTailTable(db)
    }
    const base = agentSessionRecordFixture()
    const workspaceId = `repo-preserve::${workspaceDir}`
    const record = {
      ...base,
      sessionId: `orca-preserve-fts-${id}`,
      provider: 'devin' as const,
      location: {
        ...base.location,
        workspaceId,
        workspaceKind: 'git-worktree' as const
      },
      launchDirectory: workspaceDir,
      providerHandleChain: [
        {
          ...base.providerHandleChain[0]!,
          linkId: `link-orca-preserve-fts-${id}`,
          handle: {
            kind: 'acp' as const,
            provider: 'devin' as const,
            sessionId: `devin-preserve-native-${id}`
          }
        }
      ]
    }
    db.prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES (?, ?)').run(
      record.sessionId,
      JSON.stringify(record)
    )
    db.prepare(
      `INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, 'epoch-1', 10, 1, ?)`
    ).run(record.sessionId, workspaceId, 1_775_000_600_000 + id)
    const insertItem = db.prepare(
      `INSERT INTO journal_items(
         session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
         owner_fence, hidden, root, kind, message_role, payload_json
       ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 'message', ?, ?)`
    )
    // Identical transcripts are folded by search, independently of their stored rows.
    for (const [itemId, ordinal, role, text] of [
      ['p1', 1, 'user', id === 1 ? 'Preserve heliosphere beacon' : 'Track the lunar relay'],
      ['p2', 2, 'assistant', 'Retained across scan errors.']
    ] as const) {
      insertItem.run(
        record.sessionId,
        itemId,
        ordinal,
        ordinal,
        role,
        JSON.stringify({
          itemId,
          revision: 1,
          sequence: ordinal,
          observedAt: 1_775_000_600_000,
          body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
        })
      )
    }
  } finally {
    db.close()
  }
}

describe('Orca journal FTS preservation on skipped or non-ENOENT discovery failures', () => {
  let root = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-journal-fts-preserve-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  afterAll(() => {
    workerClientHolder.current?.dispose()
    workerClientHolder.current = null
  })

  it('keeps older journal results current after a limited pass, but reports an actual scan failure', async () => {
    const roots = isolatedScanRoots(root)
    seedDevinSession(roots.orcaJournalDbPath, join(root, 'older'))
    seedDevinSession(roots.orcaJournalDbPath, join(root, 'newer'), 2)
    const databasePath = join(root, 'search-index.sqlite')
    const clock = new FakeSessionSearchClock()
    const indexer = new SessionSearchIndexer({
      databasePath,
      roots,
      historyDays: null,
      clock,
      recentPerAgent: 1,
      createStore: ({ databasePath, onError, onInvalidated }) =>
        new SessionSearchDirectStore(databasePath, onError, onInvalidated)
    })
    try {
      await indexer.start()
      const full = indexer.status()
      expect(full).toMatchObject({ phase: 'current', filesIndexed: 2 })

      clock.advance(1)
      await indexer.reconcile()
      const recent = indexer.status()
      expect(recent).toMatchObject({
        phase: 'current',
        filesIndexed: 2,
        filesDue: 0,
        filesFailed: 0,
        degradedRoots: [],
        lastSweepCompletedAt: full.lastSweepCompletedAt
      })
      expect(recent.lastReconcileAt).not.toBe(full.lastReconcileAt)
      const db = new Database(databasePath, { readonly: true })
      try {
        expect(
          new SessionSearchEngine(db)
            .search({ query: 'heliosphere' })
            .hits.map((hit) => hit.sessionId)
        ).toContain('devin-preserve-native-1')
      } finally {
        db.close()
      }

      await writeFile(roots.orcaJournalDbPath, 'not a SQLite database')
      await indexer.reconcile()
      const failed = indexer.status()
      expect(failed).toMatchObject({ phase: 'degraded', filesIndexed: 2 })
      expect(failed.degradedRoots.map(({ root }) => root)).toContain(root)
    } finally {
      await indexer.close()
    }
  })

  it('preserves indexed journal FTS rows when journal discovery is skipped or hits a non-ENOENT probe error', async () => {
    const roots = isolatedScanRoots(root)
    seedDevinSession(roots.orcaJournalDbPath, join(root, 'ws-preserve'))

    // Skipped or unenumerated journal discovery must not seed an empty enumerated container.
    expect(sessionSearchEnumeratedContainers([], [], []).has(roots.orcaJournalDbPath)).toBe(false)
    expect(
      sessionSearchEnumeratedContainers(
        [],
        [],
        [
          {
            agent: 'devin',
            rootDir: root,
            orcaJournal: true,
            sqliteContainer: { path: roots.orcaJournalDbPath, fullyEnumerated: false },
            files: []
          }
        ]
      ).has(roots.orcaJournalDbPath)
    ).toBe(false)

    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return
    }

    const indexDbPath = join(root, 'search-index-preserve.sqlite')
    const searchStore = new SessionSearchStore(indexDbPath)
    registerSessionSearchIndexConsumer(searchStore)
    try {
      await runSessionSearchPass({
        store: searchStore,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })

      await chmod(roots.orcaJournalDbPath, 0o000)
      try {
        const probeIssues: AiVaultScanIssue[] = []
        const probed = await orcaJournalDiscoveries(
          roots,
          Number.POSITIVE_INFINITY,
          probeIssues,
          []
        )
        expect(
          probeIssues.some(
            (issue) => issue.path === roots.orcaJournalDbPath && issue.kind !== 'notice'
          )
        ).toBe(true)
        expect(probed[0]?.sqliteContainer?.fullyEnumerated).toBe(false)

        const pass = await runSessionSearchPass({
          store: searchStore,
          roots,
          full: true,
          recentPerAgent: Number.POSITIVE_INFINITY,
          listings: new SessionSearchDirectoryListings()
        })
        expect(pass.degradedRoots.length).toBeGreaterThan(0)
      } finally {
        await chmod(roots.orcaJournalDbPath, 0o600)
      }

      const db = new Database(indexDbPath, { readonly: true })
      try {
        expect(
          new SessionSearchEngine(db)
            .search({ query: 'heliosphere' })
            .hits.map((hit) => hit.sessionId)
        ).toEqual(['devin-preserve-native-1'])
      } finally {
        db.close()
      }
    } finally {
      searchStore.close()
    }
  })
})
