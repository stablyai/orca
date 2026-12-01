import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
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

// #53296: legacy files must not reappear because their database row fell outside the listing limit.
test.each([
  { migratedToV2: true, expected: ['opencode2 opencode.db#ses_newer'] },
  { migratedToV2: false, expected: ['opencode opencode.db#ses_newer'] }
])(
  'a session past the scan limit keeps its legacy JSON hidden (v2: $migratedToV2)',
  async ({ migratedToV2, expected }) => {
    const dbPath = join(root, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_older', turns: [{ role: 'user', parts: ['hi'] }] },
      {
        id: 'ses_newer',
        turns: [
          { role: 'user', parts: ['hi'] },
          { role: 'user', parts: ['again'] }
        ]
      }
    ])
    if (migratedToV2) {
      copyOpenCodeSessionsToV2(dbPath, ['ses_older', 'ses_newer'])
    }
    const storageDir = join(root, 'storage')
    await mkdir(join(storageDir, 'session', 'project'), { recursive: true })
    await writeFile(
      join(storageDir, 'session', 'project', 'ses_older.json'),
      JSON.stringify({ id: 'ses_older', time: { created: 1, updated: 2 } })
    )

    const discoveries = await Promise.all(
      opencodeDiscoveries({ opencodeDbPaths: [dbPath], opencodeStorageDir: storageDir }, [], 1, [])
    )
    const listed = discoveries.flatMap((discovery) =>
      discovery.files.map((file) => `${discovery.agent} ${file.path.slice(root.length + 1)}`)
    )
    expect(listed).toEqual(expected)
  }
)

test('a separate v2 database only hides legacy files it owns past the scan limit', async () => {
  const dbPath = join(root, 'opencode-next.db')
  const directory = join(root, 'workspace')
  const storageDir = join(root, 'storage')
  const sessionDir = join(storageDir, 'session', 'project')
  writeOpenCodeSqliteDatabase(dbPath, [
    { id: 'ses_migrated', directory, turns: [] },
    {
      id: 'ses_newer',
      directory,
      turns: [
        { role: 'user', parts: ['hi'] },
        { role: 'assistant', parts: ['hello'] }
      ]
    },
    { id: 'ses_legacy', directory, turns: [] }
  ])
  copyOpenCodeSessionsToV2(dbPath, ['ses_migrated', 'ses_newer'])

  await mkdir(directory)
  await mkdir(sessionDir, { recursive: true })
  const migrated = join(sessionDir, 'ses_migrated.json')
  const legacy = join(sessionDir, 'ses_legacy.json')
  await writeFile(migrated, JSON.stringify({ id: 'ses_migrated', directory }))
  await writeFile(legacy, JSON.stringify({ id: 'ses_legacy', directory }))
  await utimes(migrated, 2, 2)
  await utimes(legacy, 1, 1)

  const discoveries = await Promise.all(
    opencodeDiscoveries({ opencodeStorageDir: storageDir, scopePaths: [directory] }, [], 1, [])
  )
  const v1 = discoveries.find((discovery) => discovery.agent === 'opencode')
  const v2 = discoveries.find((discovery) => discovery.agent === 'opencode2')
  expect(v2?.files.map((file) => file.path)).toEqual([`${dbPath}#ses_newer`])
  expect(v1?.files).toEqual([])
  expect(v1?.scopeFiles?.map((file) => file.path)).toEqual([legacy])
})
