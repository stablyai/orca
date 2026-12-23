import '../worker/session-search-worker.test-fixture'
import { appendFile, mkdir, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  writeAntigravityHistory,
  writeAntigravityTranscript
} from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../../ai-vault/session-scanner'
import { resetSessionParseCacheForTests } from '../../ai-vault/parse-cache/session-parse-cache-store'
import { parseAgentSessionFileCached } from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { withAntigravityWorkspaceScan } from '../../ai-vault/scanners/antigravity/antigravity-workspace-scan'
import { createAntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import type { OpenCodeSqliteWorkerRequest } from '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import { wslTranscriptFsTimeoutError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchIndexWriter } from '../storage/session-search-index-writer'
import { SessionSearchStore } from '../storage/session-search-store'
import {
  AntigravityWorkspaceSearchCache,
  antigravityMetadataFingerprint
} from './session-search-antigravity-workspace-cache'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { SessionSearchIndexer } from './session-search-indexer'
import {
  FakeSessionSearchClock,
  openSessionSearchIndexerHarness
} from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

const summaryQueryCounts: {
  reads: number
  failNext: boolean
  queriedIds: string[][]
} = vi.hoisted(() => ({
  reads: 0,
  failNext: false,
  queriedIds: []
}))

vi.mock(
  '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker((request: OpenCodeSqliteWorkerRequest) => {
        if (request.kind === 'antigravity-summary-workspaces') {
          summaryQueryCounts.reads += 1
          summaryQueryCounts.queriedIds.push([...request.conversationIds])
          if (summaryQueryCounts.failNext) {
            summaryQueryCounts.failNext = false
            return { id: request.id, ok: false, error: 'SQLITE_BUSY: database is locked' }
          }
        }
        return handleOpenCodeSqliteRequest(request)
      }).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

type SummaryRow = {
  conversation_id: string
  workspace_uris: string
  parent_conversation_id?: string
}

function upsertSummariesDb(
  dbPath: string,
  rows: readonly SummaryRow[],
  options?: { wal?: boolean }
): void {
  const db = new Database(dbPath)
  try {
    if (options?.wal) {
      db.pragma('journal_mode = WAL')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        workspace_uris TEXT NOT NULL,
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        last_modified_time DATETIME NOT NULL DEFAULT ''
      );
    `)
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id, last_modified_time) VALUES (?, ?, ?, ?)'
    )
    db.exec('BEGIN')
    for (const row of rows) {
      stmt.run(
        row.conversation_id,
        row.workspace_uris,
        row.parent_conversation_id ?? '',
        '2026-12-04T10:00:00Z'
      )
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function antigravityRoots(
  harness: Awaited<ReturnType<typeof openSessionSearchIndexerHarness>>,
  antigravityAppHome: string,
  antigravityBrainDir: string
) {
  return {
    ...harness.roots,
    dshSessionsDir: join(harness.root, 'dsh'),
    antigravityAppHome,
    antigravityBrainDir
  }
}

function promptRecord(text: string, createdAt = '2026-12-04T09:00:00.000Z') {
  return [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: createdAt,
      content: `<USER_REQUEST>${text}</USER_REQUEST>`
    }
  ]
}

afterEach(() => {
  resetTranscriptConsumersForTests()
  resetSessionParseCacheForTests()
  summaryQueryCounts.reads = 0
  summaryQueryCounts.failNext = false
  summaryQueryCounts.queriedIds.length = 0
})

it('populates Antigravity cwd from conversation_summaries.db and history.jsonl during search and list scans', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-ag-search-cwd')
  const home = join(harness.root, 'home')
  const cliRoot = join(home, '.gemini', 'antigravity-cli')
  const cliBrain = join(cliRoot, 'brain')
  const hubRoot = join(home, '.gemini', 'antigravity')
  const hubBrain = join(hubRoot, 'brain')
  const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  try {
    const acpId = '11111111-1111-4111-8111-111111111111'
    const childId = '22222222-2222-4222-8222-222222222222'
    const historyId = '33333333-3333-4333-8333-333333333333'
    const multiId = '44444444-4444-4444-8444-444444444444'
    const hubId = '55555555-5555-4555-8555-555555555555'
    const listScanId = '66666666-6666-4666-8666-666666666666'

    await Promise.all([
      writeAntigravityTranscript(cliBrain, acpId, promptRecord('acpworkspaceneedle')),
      writeAntigravityTranscript(cliBrain, childId, promptRecord('childworkspaceneedle')),
      writeAntigravityTranscript(cliBrain, historyId, promptRecord('historyprecedenceneedle')),
      writeAntigravityTranscript(cliBrain, multiId, promptRecord('multiworkspaceneedle')),
      writeAntigravityTranscript(hubBrain, hubId, promptRecord('hubwindowscwdneedle'))
    ])
    await writeAntigravityHistory(cliBrain, [
      {
        conversationId: historyId,
        display: 'historyprecedenceneedle',
        workspace: '/Users/ada/canonical-cli-repo',
        timestamp: '2026-12-04T09:00:00.000Z'
      }
    ])
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: acpId,
          workspace_uris: JSON.stringify(['file:///Users/ada/my%20project'])
        },
        {
          conversation_id: childId,
          workspace_uris: '[]',
          parent_conversation_id: acpId
        },
        {
          conversation_id: historyId,
          workspace_uris: JSON.stringify(['file:///Users/ada/fallback-db-repo'])
        },
        {
          conversation_id: multiId,
          workspace_uris: JSON.stringify(['file:///Users/ada/one', 'file:///Users/ada/two'])
        },
        {
          conversation_id: listScanId,
          workspace_uris: JSON.stringify(['file:///Users/ada/list-scan-repo'])
        }
      ],
      { wal: true }
    )
    await mkdir(hubRoot, { recursive: true })
    upsertSummariesDb(
      join(hubRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: hubId,
          workspace_uris: JSON.stringify(['file:///C%3A/Users/ada/win-repo'])
        }
      ],
      { wal: true }
    )

    const roots = antigravityRoots(harness, home, cliBrain)
    await runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 50,
      listings: new SessionSearchDirectoryListings()
    })

    const engine = new SessionSearchEngine(store.connection)
    expect(
      engine.search({
        query: 'acpworkspaceneedle',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/my project'] }
      }).hits
    ).toMatchObject([{ sessionId: acpId, cwd: '/Users/ada/my project' }])

    expect(
      engine.search({
        query: 'childworkspaceneedle',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/my project'] }
      }).hits
    ).toMatchObject([{ sessionId: childId, cwd: '/Users/ada/my project' }])

    expect(
      engine.search({
        query: 'historyprecedenceneedle',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/canonical-cli-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: historyId, cwd: '/Users/ada/canonical-cli-repo' }])

    expect(
      engine.search({
        query: 'hubwindowscwdneedle',
        filters: { agents: ['antigravity'], scopePaths: ['c:/Users/ada/win-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: hubId, cwd: 'C:\\Users\\ada\\win-repo' }])

    expect(
      engine.search({
        query: 'multiworkspaceneedle',
        filters: { agents: ['antigravity'] }
      }).hits
    ).toMatchObject([{ sessionId: multiId, cwd: '/Users/ada/one' }])

    // List scan publishing into the live search consumer must also write enriched cwd.
    await writeAntigravityTranscript(cliBrain, listScanId, promptRecord('listscancwdneedle'))
    await scanAiVaultSessions({ ...roots, includeAntigravityIdeSessions: true })
    expect(
      engine.search({
        query: 'listscancwdneedle',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/list-scan-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: listScanId, cwd: '/Users/ada/list-scan-repo' }])
  } finally {
    unregister()
    store.close()
    await harness.cleanup()
  }
})

it('backfills existing cwd=NULL Antigravity rows without rereading transcripts and avoids steady-state DB queries', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-ag-search-backfill')
  const home = join(harness.root, 'home')
  const cliRoot = join(home, '.gemini', 'antigravity-cli')
  const cliBrain = join(cliRoot, 'brain')
  const clock = new FakeSessionSearchClock()
  const roots = antigravityRoots(harness, home, cliBrain)

  const earlyId = 'aaaaaaaa-1111-4111-8111-111111111111'
  const lateId = 'bbbbbbbb-2222-4222-8222-222222222222'
  const unresolvedId = 'cccccccc-3333-4333-8333-333333333333'

  await Promise.all([
    writeAntigravityTranscript(cliBrain, earlyId, promptRecord('earlyacpneedle')),
    writeAntigravityTranscript(cliBrain, unresolvedId, promptRecord('unresolvedmulti'))
  ])

  const indexer = new SessionSearchIndexer({
    databasePath: harness.databasePath,
    roots,
    historyDays: null,
    clock,
    recentPerAgent: 50
  })
  try {
    await indexer.initialize()
    await indexer.start()
    await indexer.settled()
    expect(indexer.status().filesIndexed).toBe(2)

    // Before conversation_summaries.db exists, both sessions are indexed with cwd = NULL.
    const beforeScoped = harness.read(
      (db) =>
        new SessionSearchEngine(db).search({
          query: 'earlyacpneedle',
          filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/project-alpha'] }
        }).hits
    )
    expect(beforeScoped).toEqual([])
    const generationBefore = indexer.generation()

    // Now conversation_summaries.db appears without touching transcript.jsonl mtime/size.
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: earlyId,
          workspace_uris: JSON.stringify(['file:///Users/ada/project-alpha'])
        },
        {
          conversation_id: unresolvedId,
          workspace_uris: '[]'
        }
      ],
      { wal: true }
    )

    summaryQueryCounts.reads = 0
    await indexer.reconcile({ full: true })
    await indexer.settled()

    expect(summaryQueryCounts.reads).toBe(1)
    expect(indexer.generation()).toBeGreaterThan(generationBefore)
    const afterScoped = harness.read(
      (db) =>
        new SessionSearchEngine(db).search({
          query: 'earlyacpneedle',
          filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/project-alpha'] }
        }).hits
    )
    expect(afterScoped).toMatchObject([{ sessionId: earlyId, cwd: '/Users/ada/project-alpha' }])

    // Steady-state pass with unchanged metadata must do zero DB lookups despite unresolvedId having cwd=NULL.
    summaryQueryCounts.reads = 0
    await indexer.reconcile({ full: true })
    await indexer.settled()
    expect(summaryQueryCounts.reads).toBe(0)

    // Late-arriving WAL update for a newly closed ACP session heals it on the next pass.
    await writeAntigravityTranscript(cliBrain, lateId, promptRecord('lateacpneedle'))
    await indexer.reconcile({ full: false })
    await indexer.settled()
    expect(
      harness.read(
        (db) =>
          new SessionSearchEngine(db).search({
            query: 'lateacpneedle',
            filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/project-beta'] }
          }).hits
      )
    ).toEqual([])

    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: lateId,
          workspace_uris: JSON.stringify(['file:///Users/ada/project-beta'])
        }
      ],
      { wal: true }
    )

    summaryQueryCounts.reads = 0
    await indexer.reconcile({ full: false })
    await indexer.settled()
    expect(summaryQueryCounts.reads).toBe(1)
    expect(
      harness.read(
        (db) =>
          new SessionSearchEngine(db).search({
            query: 'lateacpneedle',
            filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/project-beta'] }
          }).hits
      )
    ).toMatchObject([{ sessionId: lateId, cwd: '/Users/ada/project-beta' }])

    // Corrupt DB must never fail indexing or lose indexed rows.
    const corruptHome = join(harness.root, 'corrupt-home')
    const corruptRoot = join(corruptHome, '.gemini', 'antigravity-cli')
    const corruptBrain = join(corruptRoot, 'brain')
    await writeAntigravityTranscript(corruptBrain, 'corrupt-id', promptRecord('corruptdbneedle'))
    await writeFile(join(corruptRoot, 'conversation_summaries.db'), 'not-a-sqlite-db')
    const corruptStore = new SessionSearchStore(join(harness.root, 'corrupt-search.sqlite'))
    const unregisterCorrupt = registerSessionSearchIndexConsumer(corruptStore)
    try {
      await runSessionSearchPass({
        store: corruptStore,
        roots: antigravityRoots(harness, corruptHome, corruptBrain),
        full: true,
        recentPerAgent: 10,
        listings: new SessionSearchDirectoryListings()
      })
      expect(
        new SessionSearchEngine(corruptStore.connection).search({
          query: 'corruptdbneedle',
          filters: { agents: ['antigravity'] }
        }).hits
      ).toMatchObject([{ sessionId: 'corrupt-id', cwd: null }])
    } finally {
      unregisterCorrupt()
      corruptStore.close()
    }
  } finally {
    await indexer.close()
    await harness.cleanup()
  }
})

it('recovers after transient summary failures, caches unchanged metadata, isolates WSL metadata timeouts, and preserves cwd on unenriched republish', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-ag-search-invariants')
  const home = join(harness.root, 'home')
  const cliRoot = join(home, '.gemini', 'antigravity-cli')
  const cliBrain = join(cliRoot, 'brain')
  const store = new SessionSearchStore(join(harness.root, 'transient.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  const cache = new AntigravityWorkspaceSearchCache()
  const roots = antigravityRoots(harness, home, cliBrain)
  const runFull = (readDeadline?: () => () => boolean) =>
    runSessionSearchPass({
      store,
      roots,
      full: true,
      recentPerAgent: 10,
      listings: new SessionSearchDirectoryListings(),
      antigravityWorkspaceCache: cache,
      ...(readDeadline ? { readDeadline } : {})
    })
  try {
    // 1. Transient summary failure must not poison the memo: next pass recovers without DB changes.
    const transientId = 'dddddddd-4444-4444-8444-444444444444'
    await writeAntigravityTranscript(cliBrain, transientId, promptRecord('transientrecovery'))
    await runFull()
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: transientId,
          workspace_uris: JSON.stringify(['file:///Users/ada/recovered-repo'])
        }
      ],
      { wal: true }
    )
    summaryQueryCounts.failNext = true
    await runFull()
    const engine = new SessionSearchEngine(store.connection)
    expect(
      engine.search({
        query: 'transientrecovery',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/recovered-repo'] }
      }).hits
    ).toEqual([])

    await runFull()
    expect(
      engine.search({
        query: 'transientrecovery',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/recovered-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: transientId, cwd: '/Users/ada/recovered-repo' }])

    // 2. Appending a transcript with unchanged history.jsonl reuses cached parsed index.
    const historyPath = join(cliRoot, 'history.jsonl')
    await writeAntigravityHistory(cliBrain, [
      {
        conversationId: transientId,
        display: 'transientrecovery',
        workspace: '/Users/ada/recovered-repo',
        timestamp: '2026-12-04T09:00:00.000Z'
      }
    ])
    let historyReads = 0
    const indexCache = new AntigravityWorkspaceSearchCache().indexCache
    const fp = (p: string) => antigravityMetadataFingerprint(p)
    const makeResolver = () =>
      createAntigravityWorkspaceResolver(
        async (p) => {
          if (p === historyPath) {
            historyReads += 1
            return JSON.stringify({
              conversationId: transientId,
              display: 'transientrecovery',
              workspace: '/Users/ada/recovered-repo',
              timestamp: '2026-12-04T09:00:00.000Z'
            })
          }
          return null
        },
        undefined,
        { indexCache, fingerprintMetadata: fp }
      )
    const stub = {
      agent: 'antigravity' as const,
      sessionId: transientId,
      filePath: join(cliBrain, transientId, '.system_generated', 'logs', 'transcript.jsonl'),
      cwd: null
    }
    expect((await makeResolver().enrich(stub, historyPath)).cwd).toBe('/Users/ada/recovered-repo')
    await appendFile(stub.filePath, `${JSON.stringify(promptRecord('secondturn')[0])}\n`)
    expect((await makeResolver().enrich(stub, historyPath)).cwd).toBe('/Users/ada/recovered-repo')
    expect(historyReads).toBe(1)

    // 3. Metadata WslTranscriptFsError during consumer enrichment must not mark the transcript failed.
    const wslId = 'eeeeeeee-5555-4555-8555-555555555555'
    const wslTranscript = await writeAntigravityTranscript(
      cliBrain,
      wslId,
      promptRecord('wslmetadataisolation')
    )
    const wslStat = await stat(wslTranscript)
    await withAntigravityWorkspaceScan(
      {
        discoveries: [],
        indexCache: new AntigravityWorkspaceSearchCache().indexCache,
        fingerprintMetadata: async () => {
          throw wslTranscriptFsTimeoutError()
        }
      },
      async (scan) => {
        await parseAgentSessionFileCached(
          {
            agent: 'antigravity',
            file: {
              path: wslTranscript,
              mtimeMs: wslStat.mtimeMs,
              modifiedAt: wslStat.mtime.toISOString(),
              sizeBytes: wslStat.size
            },
            codexHome: null,
            antigravityHistoryPath: historyPath
          },
          process.platform,
          undefined,
          'whole'
        )
        expect(
          scan.sawTransientFailure(historyPath, join(cliRoot, 'conversation_summaries.db'))
        ).toBe(true)
      }
    )
    const wslRow = store.files().find((row) => row.path === wslTranscript)
    expect(wslRow).toMatchObject({ state: 'current', failCount: 0, cwdMissing: true })

    // 4. Cold title-read republish without antigravityHistoryPath/resolver preserves backfilled cwd.
    expect(
      store.applyAntigravityUpdate({
        column: 'cwd',
        values: [[wslTranscript, '/Users/ada/preserved-repo']]
      })
    ).toEqual([wslTranscript])
    resetSessionParseCacheForTests()
    const parsedSession = await parseAgentSessionFileCached(
      {
        agent: 'antigravity',
        file: {
          path: wslTranscript,
          mtimeMs: wslStat.mtimeMs,
          modifiedAt: wslStat.mtime.toISOString(),
          sizeBytes: wslStat.size
        },
        codexHome: null
      },
      process.platform,
      undefined,
      'whole'
    )
    expect(parsedSession).not.toBeNull()
    expect(
      engine.search({
        query: 'wslmetadataisolation',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/preserved-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: wslId, cwd: '/Users/ada/preserved-repo' }])

    // 5. Provisional append chunk write crossing commitChars must preserve backfilled Antigravity cwd.
    const cursorRow = store.connection
      .prepare('SELECT byte_offset FROM files WHERE path = ?')
      .get(wslTranscript)
    const byteOffset = Number(cursorRow?.byte_offset)
    const smallChunkWriter = new SessionSearchIndexWriter(store.connection, 16)
    try {
      const appendWrite = smallChunkWriter.beginWrite(
        {
          agent: 'antigravity',
          file: {
            path: wslTranscript,
            mtimeMs: wslStat.mtimeMs + 1,
            modifiedAt: wslStat.mtime.toISOString(),
            sizeBytes: wslStat.size + 64
          },
          codexHome: null
        },
        'append',
        byteOffset,
        () => ({
          sessionId: wslId,
          title: 'wslmetadataisolation',
          cwd: null,
          createdAt: '2026-12-04T09:00:00.000Z',
          updatedAt: '2026-12-04T09:01:00.000Z'
        })
      )
      expect(appendWrite).not.toBeNull()
      appendWrite!.add({
        role: 'user',
        text: 'provisionalappendchunkexceedingthreshold',
        timestamp: '2026-12-04T09:01:00.000Z'
      })
      const committed = appendWrite!.commit({
        session: {
          ...parsedSession!,
          cwd: null,
          updatedAt: '2026-12-04T09:01:00.000Z',
          messageCount: 2
        },
        byteOffset: byteOffset + 64,
        incomplete: false
      })
      expect(committed).toBe(true)
    } finally {
      smallChunkWriter.close()
    }
    expect(
      engine.search({
        query: 'provisionalappendchunkexceedingthreshold',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/preserved-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: wslId, cwd: '/Users/ada/preserved-repo' }])

    // 6. Concurrent backfill between a NULL-cwd provisional chunk and final commit is preserved.
    const raceId = 'ffffffff-6666-4666-8666-666666666666'
    const raceTranscript = await writeAntigravityTranscript(
      cliBrain,
      raceId,
      promptRecord('concurrentbackfillrace')
    )
    const raceStat = await stat(raceTranscript)
    const raceParsed = await parseAgentSessionFileCached(
      {
        agent: 'antigravity',
        file: {
          path: raceTranscript,
          mtimeMs: raceStat.mtimeMs,
          modifiedAt: raceStat.mtime.toISOString(),
          sizeBytes: raceStat.size
        },
        codexHome: null
      },
      process.platform,
      undefined,
      'whole'
    )
    const raceCursor = store.connection
      .prepare('SELECT byte_offset FROM files WHERE path = ?')
      .get(raceTranscript)
    const raceWriter = new SessionSearchIndexWriter(store.connection, 16)
    try {
      const write = raceWriter.beginWrite(
        {
          agent: 'antigravity',
          file: {
            path: raceTranscript,
            mtimeMs: raceStat.mtimeMs + 1,
            modifiedAt: raceStat.mtime.toISOString(),
            sizeBytes: raceStat.size + 64
          },
          codexHome: null
        },
        'append',
        Number(raceCursor?.byte_offset),
        () => ({
          sessionId: raceId,
          title: 'concurrentbackfillrace',
          cwd: null,
          createdAt: '2026-12-04T09:00:00.000Z',
          updatedAt: '2026-12-04T09:01:00.000Z'
        })
      )
      write!.add({
        role: 'user',
        text: 'provisionalchunkwhilecwdisnull',
        timestamp: '2026-12-04T09:01:00.000Z'
      })
      // Concurrent backfill populates cwd after the provisional chunk committed NULL.
      expect(
        store.applyAntigravityUpdate({
          column: 'cwd',
          values: [[raceTranscript, '/Users/ada/raced-backfill']]
        })
      ).toEqual([raceTranscript])
      expect(
        write!.commit({
          session: { ...raceParsed!, cwd: null, messageCount: 2 },
          byteOffset: Number(raceCursor?.byte_offset) + 64,
          incomplete: false
        })
      ).toBe(true)
    } finally {
      raceWriter.close()
    }
    expect(
      engine.search({
        query: 'provisionalchunkwhilecwdisnull',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/raced-backfill'] }
      }).hits
    ).toMatchObject([{ sessionId: raceId, cwd: '/Users/ada/raced-backfill' }])

    const parseUnenriched = async (filePath: string) => {
      const s = await stat(filePath)
      return parseAgentSessionFileCached(
        {
          agent: 'antigravity',
          file: {
            path: filePath,
            mtimeMs: s.mtimeMs,
            modifiedAt: s.mtime.toISOString(),
            sizeBytes: s.size
          },
          codexHome: null
        },
        process.platform,
        undefined,
        'whole'
      )
    }

    // 7. Search-pass summary prefetch queries only admitted transcripts, skipping unchanged rows.
    await runFull()
    const admittedOnlyId = '12121212-7777-4777-8777-777777777777'
    await writeAntigravityTranscript(cliBrain, admittedOnlyId, promptRecord('admittedonlyneedle'))
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: admittedOnlyId,
          workspace_uris: JSON.stringify(['file:///Users/ada/admitted-only'])
        }
      ],
      { wal: true }
    )
    summaryQueryCounts.queriedIds.length = 0
    await runFull()
    expect(summaryQueryCounts.queriedIds).toEqual([[admittedOnlyId]])

    // 8. Expired deadline during indexing skips ahead-of-admission prefetch (queries only the 1 read ID).
    const overdueA = '23232323-8888-4888-8888-888888888888'
    const overdueB = '34343434-9999-4999-8999-999999999999'
    await Promise.all([
      writeAntigravityTranscript(cliBrain, overdueA, promptRecord('overdueprefetcha')),
      writeAntigravityTranscript(cliBrain, overdueB, promptRecord('overdueprefetchb'))
    ])
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        { conversation_id: overdueA, workspace_uris: JSON.stringify(['file:///Users/ada/oa']) },
        { conversation_id: overdueB, workspace_uris: JSON.stringify(['file:///Users/ada/ob']) }
      ],
      { wal: true }
    )
    summaryQueryCounts.queriedIds.length = 0
    await runFull(() => () => true)
    expect(summaryQueryCounts.queriedIds.length).toBe(1)
    expect(summaryQueryCounts.queriedIds[0]?.length).toBe(1)

    // 9. After fullComplete, a newly indexed older-mtime transcript is still backfilled via sessionRowId.
    const olderId = '45454545-1111-4111-8111-111111111111'
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: olderId,
          workspace_uris: JSON.stringify(['file:///Users/ada/restored-older'])
        }
      ],
      { wal: true }
    )
    await runFull()
    const olderTranscript = await writeAntigravityTranscript(
      cliBrain,
      olderId,
      promptRecord('restoredoldermtime')
    )
    const ancientDate = new Date('2025-01-01T00:00:00.000Z')
    await utimes(olderTranscript, ancientDate, ancientDate)
    await parseUnenriched(olderTranscript)
    await runFull()
    expect(
      engine.search({
        query: 'restoredoldermtime',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/restored-older'] }
      }).hits
    ).toMatchObject([{ sessionId: olderId, cwd: '/Users/ada/restored-older' }])

    // 10. Backfill preserves legacy prompt-only history precedence over conversation_summaries.db fallback.
    const legacyId = '56565656-2222-4222-8222-222222222222'
    const legacyTranscript = await writeAntigravityTranscript(
      cliBrain,
      legacyId,
      promptRecord('legacypromptprecedence', '2026-12-04T12:00:00.000Z')
    )
    await parseUnenriched(legacyTranscript)
    await writeAntigravityHistory(cliBrain, [
      {
        display: 'legacypromptprecedence',
        workspace: '/Users/ada/canonical-prompt-repo',
        timestamp: '2026-12-04T12:00:00.500Z'
      }
    ])
    upsertSummariesDb(
      join(cliRoot, 'conversation_summaries.db'),
      [
        {
          conversation_id: legacyId,
          workspace_uris: JSON.stringify(['file:///Users/ada/lower-priority-db-repo'])
        }
      ],
      { wal: true }
    )
    await runFull()
    expect(
      engine.search({
        query: 'legacypromptprecedence',
        filters: { agents: ['antigravity'], scopePaths: ['/Users/ada/canonical-prompt-repo'] }
      }).hits
    ).toMatchObject([{ sessionId: legacyId, cwd: '/Users/ada/canonical-prompt-repo' }])
  } finally {
    unregister()
    store.close()
    await harness.cleanup()
  }
})
