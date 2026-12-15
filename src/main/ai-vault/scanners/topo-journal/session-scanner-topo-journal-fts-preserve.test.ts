import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
<<<<<<< HEAD:src/main/ai-vault/scanners/topo-journal/session-scanner-topo-journal-fts-preserve.test.ts
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as TopoJournalWorker from './session-scanner-topo-journal-worker'

const workerClientHolder = vi.hoisted(
  (): { current: TopoJournalWorker.TopoJournalSqliteWorkerClient | null } => ({ current: null })
)

vi.mock('./session-scanner-topo-journal-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof TopoJournalWorker>()
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const client = () => {
    workerClientHolder.current ??= new actual.TopoJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'topo-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=topo-source']
        })
    })
    return workerClientHolder.current
  }
  return {
    ...actual,
    getTopoJournalSqliteClient: async () => client(),
    discoverTopoJournalRowsViaWorker: (
      args: Parameters<typeof actual.discoverTopoJournalRowsViaWorker>[0]
    ) => client().discover(args),
    parseTopoJournalSessionViaWorker: (
      args: Parameters<typeof actual.parseTopoJournalSessionViaWorker>[0]
    ) => client().parse(args),
    captureTopoJournalSessionViaWorker: (
      args: Parameters<typeof actual.captureTopoJournalSessionViaWorker>[0]
    ) => client().capture(args)
  }
})
=======

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/ai-vault/scanners/orca-journal/session-scanner-orca-journal-fts-preserve.test.ts

import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from '../../../native-chat/agent-session-journal/database/journal-text-tail-schema'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { sessionSearchEnumeratedContainers } from '../../../ai-vault-search/discovery/session-search-synthetic-sources'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import { isolatedScanRoots } from '../../scanner-fixtures/session-scanner-test-fixtures'
import { topoJournalDiscoveries } from './session-scanner-topo-journal-sources'

function seedSingleDevinSession(dbPath: string, workspaceDir: string): void {
  const db = new Database(dbPath)
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    ensureJournalTextTailTable(db)
    const base = agentSessionRecordFixture()
    const workspaceId = `repo-preserve::${workspaceDir}`
    const record = {
      ...base,
      sessionId: 'topo-preserve-fts-1',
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
          linkId: 'link-topo-preserve-fts-1',
          handle: {
            kind: 'acp' as const,
            provider: 'devin' as const,
            sessionId: 'devin-preserve-native-1'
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
       VALUES (?, ?, 'epoch-1', 10, 1, 1775000600000)`
    ).run(record.sessionId, workspaceId)
    const insertItem = db.prepare(
      `INSERT INTO journal_items(
         session_id, epoch, item_id, ordinal, revision, sequence, sequence_index,
         owner_fence, hidden, root, kind, message_role, payload_json
       ) VALUES (?, 'epoch-1', ?, ?, 1, ?, 0, 1, 0, 1, 'message', ?, ?)`
    )
    for (const [itemId, ordinal, role, text] of [
      ['p1', 1, 'user', 'Preserve heliosphere beacon'],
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

describe('Topo journal FTS preservation on skipped or non-ENOENT discovery failures', () => {
  let root = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'topo-journal-fts-preserve-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  it('preserves indexed journal FTS rows when journal discovery is skipped or hits a non-ENOENT probe error', async () => {
    const roots = isolatedScanRoots(root)
    seedSingleDevinSession(roots.topoJournalDbPath, join(root, 'ws-preserve'))

    // Skipped or unenumerated journal discovery must not seed an empty enumerated container.
    expect(sessionSearchEnumeratedContainers([], [], []).has(roots.topoJournalDbPath)).toBe(false)
    expect(
      sessionSearchEnumeratedContainers(
        [],
        [],
        [
          {
            agent: 'devin',
            rootDir: root,
            topoJournal: true,
            sqliteContainer: { path: roots.topoJournalDbPath, fullyEnumerated: false },
            files: []
          }
        ]
      ).has(roots.topoJournalDbPath)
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

      await chmod(roots.topoJournalDbPath, 0o000)
      try {
        const probeIssues: AiVaultScanIssue[] = []
        const probed = await topoJournalDiscoveries(
          roots,
          Number.POSITIVE_INFINITY,
          probeIssues,
          []
        )
        expect(
          probeIssues.some(
            (issue) => issue.path === roots.topoJournalDbPath && issue.kind !== 'notice'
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
        await chmod(roots.topoJournalDbPath, 0o600)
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
