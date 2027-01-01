import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { SessionSearchDirectoryListings } from '../discovery/session-search-directory-listings'
import { registerSessionSearchIndexConsumer } from './session-search-index-consumer'
import { runSessionSearchIndexPass } from './session-search-index-pass'
import { SessionSearchStore } from '../storage/session-search-store'
import { resetTranscriptConsumersForTests } from '../../ai-vault/transcripts/session-transcript-consumers'
import { parseAgentSessionFileCached } from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { resetSessionParseCacheForTests } from '../../ai-vault/parse-cache/session-parse-cache-store'
import {
  writeOpenCodeSqliteDatabase,
  appendOpenCodeSqliteTurn
} from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture'
import { listOpenCodeSqliteSessions } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-list'
import SyncDatabase from '../../sqlite/sync-database'
import { SessionSearchWorkerStore } from '../worker/session-search-worker-store'
import { TranscriptMessageChannel } from '../../ai-vault/transcripts/session-transcript-channel'
import { syntheticSession, userMessages } from '../storage/session-search-index-test-fixture'
import { readIndexGeneration } from '../storage/session-search-index-generation'
import type { SessionSearchIndexStore } from '../storage/session-search-store-types'

vi.mock(
  '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client',
  async () => {
    const { OpenCodeSqliteWorkerClient } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
    const { handleOpenCodeSqliteRequest } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
    const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
    const client = new OpenCodeSqliteWorkerClient({
      workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
    })
    return { getNativeOpenCodeSqliteClient: async () => client }
  }
)

const id = 'ses_test'
let harness: Awaited<ReturnType<typeof openSessionSearchIndexerHarness>>
let store: SessionSearchIndexStore
let path: string

async function setup(worker: boolean) {
  harness = await openSessionSearchIndexerHarness('ss-opencode-snapshot')
  path = join(harness.root, 'opencode.db')
  writeOpenCodeSqliteDatabase(path, [
    {
      id,
      turns: Array.from({ length: 12 }, (_, i) => ({ role: 'user', parts: [`entry${i}`] }))
    }
  ])
  store = worker
    ? new SessionSearchWorkerStore(harness.databasePath, (error) => {
        throw error
      })
    : new SessionSearchStore(harness.databasePath)
  await store.prepare?.()
  registerSessionSearchIndexConsumer(store)
}

afterEach(async () => {
  resetSessionParseCacheForTests()
  resetTranscriptConsumersForTests()
  store.close()
  if (store instanceof SessionSearchWorkerStore) {
    await store.retired()
  }
  await harness.cleanup()
})

function change(sql: string) {
  const db = new SyncDatabase(path)
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

async function scan(cold = false) {
  const [candidate] = await listOpenCodeSqliteSessions({ dbPaths: [path], limit: 5, issues: [] })
  resetSessionParseCacheForTests()
  await (cold
    ? parseAgentSessionFileCached(candidate!, process.platform)
    : runSessionSearchIndexPass(store, [candidate!], {
        listings: new SessionSearchDirectoryListings(),
        rows: new Map(store.files().map((row) => [row.path, row]))
      }))
  await store.flush?.()
}

function indexed() {
  return harness.read((db) => ({
    ...db
      .prepare(`SELECT s.id, s.title, MAX(m.id) AS last, COUNT(m.id) AS n FROM sessions s
      JOIN messages m ON m.session_row_id = s.id GROUP BY s.id`)
      .get(),
    generation: readIndexGeneration(db)
  }))
}

it.each([false, true])('only appends past a proven SQLite snapshot, worker=%s', async (worker) => {
  await setup(worker)
  await scan()
  const first = indexed()
  expect(first).toMatchObject({ id: 1, last: 12, n: 12 })
  await scan(true)
  expect(indexed()).toEqual(first)

  change("UPDATE session SET title='Retitled', time_updated=time_updated+1")
  await scan()
  expect(indexed()).toMatchObject({ id: 1, title: 'Retitled', last: 12, n: 12 })

  appendOpenCodeSqliteTurn(path, id, { role: 'assistant', parts: ['suffix'] })
  await scan()
  expect(indexed()).toMatchObject({ id: 1, last: 13, n: 13 })

  // Beyond the short deduplication hash, without changing the session timestamp.
  change(
    `UPDATE part SET data = json_set(data, '$.text', 'revised') WHERE json_extract(data, '$.text')='entry10'`
  )
  await scan(true)
  expect(indexed()).toMatchObject({ id: 2, n: 13 })
  expect(
    harness.read(
      (db) =>
        db
          .prepare(`SELECT user_text FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
    JOIN sessions s ON s.id = m.session_row_id WHERE messages_fts MATCH 'revised'`)
          .get()?.user_text
    )
  ).toBe('revised')

  change(
    `DELETE FROM message WHERE json_extract(data, '$.role')='assistant'; UPDATE session SET time_updated=time_updated+1`
  )
  await scan()
  expect(indexed()).toMatchObject({ id: 3, n: 12 })
})

it.each([false, true])(
  'holds failed captures out of cold listings until the session changes, worker=%s',
  async (worker) => {
    await setup(worker)
    change('ALTER TABLE part RENAME TO damaged')
    for (let i = 0; i < 3; i++) {
      await scan()
    }
    expect(store.files()[0]).toMatchObject({ state: 'failed', failCount: 3 })
    await scan(true)
    expect(store.files()[0]).toMatchObject({ state: 'failed', failCount: 3 })
    change('ALTER TABLE damaged RENAME TO part; UPDATE session SET time_updated=time_updated+1')
    await scan()
    expect(store.files()[0]).toMatchObject({ state: 'current', failCount: 0 })
    expect(indexed()).toMatchObject({ n: 12 })
  }
)

it.each([false, true])(
  'a stale read cannot undo a newer metadata-only update, worker=%s',
  async (worker) => {
    await setup(worker)
    const [candidate] = await listOpenCodeSqliteSessions({ dbPaths: [path], limit: 5, issues: [] })
    function begin(mtimeMs: number, text: string, title: string | null) {
      const channel = new TranscriptMessageChannel()
      channel.beginRead({
        candidate: { ...candidate!, file: { ...candidate!.file, mtimeMs } },
        mode: 'replace',
        previousByteOffset: 0,
        indexing: true
      })
      const messages = userMessages(text, 1)
      for (const message of messages.slice(channel.startSnapshot(messages))) {
        channel.push(message)
      }
      return async () => {
        const session = title
          ? syntheticSession({ sessionId: id, agent: 'opencode', filePath: path, title })
          : null
        channel.finishRead({ session, byteOffset: 0, incomplete: false })
        await store.flush?.()
      }
    }
    await begin(1, 'base', 'old')()
    const edit = begin(2, 'edited', 'stale')
    const deletion = begin(2, 'edited', null)
    await begin(3, 'base', 'newer')()
    const latest = indexed()
    expect(latest).toMatchObject({ id: 1, title: 'newer', n: 1 })
    await edit()
    await deletion()
    expect(indexed()).toEqual(latest)
    expect(store.files()[0]).toMatchObject({ mtimeMs: 3, state: 'current', failCount: 0 })
  }
)
