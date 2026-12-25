import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { writeAntigravityTranscript } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import type { OpenCodeSqliteWorkerRequest } from '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { SessionSearchEngine } from '../query/session-search-engine'
import { SessionSearchStore } from '../storage/session-search-store'
import { AntigravityWorkspaceSearchCache } from './session-search-antigravity-workspace-cache'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { runSessionSearchPass } from './session-search-pass'

const titleReads = vi.hoisted(() => ({ busy: false }))

vi.mock(
  '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker((request: OpenCodeSqliteWorkerRequest) =>
        request.kind === 'antigravity-summary-titles' && titleReads.busy
          ? { id: request.id, ok: false, error: 'SQLITE_BUSY: database is locked' }
          : handleOpenCodeSqliteRequest(request)
      ).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

it('indexes a rename that never touched the transcript, and never swaps in an older title while the database is busy', async () => {
  const harness = await openSessionSearchIndexerHarness('orca-ag-title-backfill')
  const home = join(harness.root, 'home')
  const cliRoot = join(home, '.gemini', 'antigravity-cli')
  const brain = join(cliRoot, 'brain')
  const sessionId = '11111111-2222-4333-8444-555555555555'
  const store = new SessionSearchStore(join(harness.root, 'search.sqlite'))
  const unregister = registerSessionSearchIndexConsumer(store)
  const antigravityWorkspaceCache = new AntigravityWorkspaceSearchCache()
  await mkdir(join(cliRoot, 'cache'), { recursive: true })
  const summaries = new Database(join(cliRoot, 'conversation_summaries.db'))
  summaries.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)`)
  const rename = (title: string) =>
    summaries
      .prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?)')
      .run(sessionId, title)
  const indexedTitleAfterPass = async () => {
    await runSessionSearchPass({
      store,
      roots: {
        ...harness.roots,
        dshSessionsDir: join(harness.root, 'dsh'),
        antigravityAppHome: home,
        antigravityBrainDir: brain
      },
      full: false,
      recentPerAgent: 10,
      listings: new SessionSearchDirectoryListings(),
      antigravityWorkspaceCache
    })
    return new SessionSearchEngine(store.connection)
      .search({ query: 'title', filters: { agents: ['antigravity'] } })
      .hits.map((hit) => hit.title)
  }

  try {
    await writeFile(
      join(cliRoot, 'cache', 'conversation_metadata.json'),
      JSON.stringify({
        conversations: { [sessionId]: { summary: { ID: sessionId, Title: 'Oldest title' } } }
      })
    )
    await writeAntigravityTranscript(brain, sessionId, [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-04T09:00:00.000Z',
        content: '<USER_REQUEST>opening prompt</USER_REQUEST>'
      }
    ])
    rename('First title')
    expect(await indexedTitleAfterPass()).toEqual(['First title'])

    rename('Second title')
    expect(await indexedTitleAfterPass()).toEqual(['Second title'])

    rename('Third title')
    titleReads.busy = true
    expect(await indexedTitleAfterPass()).toEqual(['Second title'])
    titleReads.busy = false
    expect(await indexedTitleAfterPass()).toEqual(['Third title'])
  } finally {
    unregister()
    summaries.close()
    store.close()
    await harness.cleanup()
  }
})
