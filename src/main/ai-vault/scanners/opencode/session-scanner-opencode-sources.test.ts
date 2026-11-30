import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  copyOpenCodeSessionsToV2,
  writeOpenCodeSqliteDatabase
} from './sqlite/session-scanner-opencode-sqlite-fixture'
import { opencodeDiscoveries } from './session-scanner-opencode-sources'

// The real reader client and handler behind an in-process worker instead of the built worker bundle.
vi.mock('./reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('./reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('./reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-opencode-shared-db-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// #52576: two owners of one `<db>#<id>` key make every reconcile purge and re-index it.
test('a session copied into session_v2 is listed once, by OpenCode 2', async () => {
  const dbPath = join(root, 'opencode.db')
  writeOpenCodeSqliteDatabase(dbPath, [
    { id: 'ses_v1only', turns: [{ role: 'user', parts: ['hi'] }] },
    { id: 'ses_migrated', turns: [{ role: 'user', parts: ['hi'] }] }
  ])
  copyOpenCodeSessionsToV2(dbPath, ['ses_migrated'])
  // OpenCode's JSON-to-SQLite import leaves the pre-SQLite transcript behind.
  const storageDir = join(root, 'storage')
  await mkdir(join(storageDir, 'session', 'project'), { recursive: true })
  await writeFile(
    join(storageDir, 'session', 'project', 'ses_migrated.json'),
    JSON.stringify({ id: 'ses_migrated', time: { created: 1, updated: 2 } })
  )

  const discoveries = await Promise.all(
    opencodeDiscoveries({ opencodeDbPaths: [dbPath], opencodeStorageDir: storageDir }, [], 100, [])
  )
  const listed = discoveries
    .flatMap((discovery) =>
      discovery.files.map((file) => `${discovery.agent} ${file.path.slice(root.length + 1)}`)
    )
    .sort()
  expect(listed).toEqual(['opencode opencode.db#ses_v1only', 'opencode2 opencode.db#ses_migrated'])
})
