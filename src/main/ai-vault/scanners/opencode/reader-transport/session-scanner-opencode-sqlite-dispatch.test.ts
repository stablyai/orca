import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../../../sqlite/sync-database'
import { clearOpenCodeSqliteDiscoveryCache } from './session-scanner-opencode-sqlite-discovery-cache'
import {
  listPaths,
  listViaDispatch,
  seedDevinStore,
  seedHermesStore,
  seedOpenCodeStore,
  storedIdsViaDispatch
} from './session-scanner-opencode-sqlite.test-fixture'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearOpenCodeSqliteDiscoveryCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('handleOpenCodeSqliteRequest discovery cache correctness', () => {
  it('returns pristine cached results across all five SQLite agents and stored-session-ids despite caller mutation', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-cache-')
    const openCodeDb = join(dir, 'opencode.db')
    const zcodeDb = join(dir, 'db.sqlite')
    const hermesDb = join(dir, 'state.db')
    const devinDb = join(dir, 'sessions.db')

    seedOpenCodeStore(openCodeDb, {
      v1: [{ id: 'v1-only', timeUpdated: 1_000 }],
      v2: [{ id: 'v2-only', timeUpdated: 2_000 }],
      wal: true
    })
    seedOpenCodeStore(zcodeDb, { v1: [{ id: 'zc-1', timeUpdated: 3_000 }] })
    seedHermesStore(hermesDb)
    seedDevinStore(devinDb)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })

    const readOtherAgents = async () => ({
      v2: await listPaths({ dbPaths: [openCodeDb], limit: 200, agent: 'opencode2' }),
      zcode: await listPaths({ dbPaths: [zcodeDb], limit: 200, agent: 'zcode' }),
      hermes: await listPaths({ dbPaths: [hermesDb], limit: 200, agent: 'hermes' }),
      devin: await listPaths({ dbPaths: [devinDb], limit: 200, agent: 'devin' })
    })
    const expectedOther = {
      v2: [`${openCodeDb}#v2-only`],
      zcode: [`${zcodeDb}#zc-1`],
      hermes: [`${hermesDb}#hermes-1`],
      devin: [`${devinDb}#devin-1`]
    }

    const v1First = await listViaDispatch({ dbPaths: [openCodeDb], limit: 200 })
    const storedFirst = await storedIdsViaDispatch(openCodeDb, ['v1-only', 'v2-only', 'missing'])
    expect(v1First.candidates.map((c) => c.file.path)).toEqual([`${openCodeDb}#v1-only`])
    expect(await readOtherAgents()).toEqual(expectedOther)
    expect(storedFirst).toEqual(['v1-only', 'v2-only'])

    v1First.candidates[0].file.mtimeMs = 0
    v1First.candidates.push({
      agent: 'opencode',
      file: { path: `${openCodeDb}#mutated`, mtimeMs: 99, modifiedAt: new Date(99).toISOString() },
      codexHome: null
    })
    storedFirst.push('mutated')

    const v1Second = await listViaDispatch({ dbPaths: [openCodeDb], limit: 200 })
    expect(v1Second.candidates.map((c) => [c.file.path, c.file.mtimeMs])).toEqual([
      [`${openCodeDb}#v1-only`, 1_000]
    ])
    expect(await readOtherAgents()).toEqual(expectedOther)
    expect(await storedIdsViaDispatch(openCodeDb, ['v1-only', 'v2-only', 'missing'])).toEqual([
      'v1-only',
      'v2-only'
    ])
  })

  it('bypasses unsettled DBs and invalidates warm caches on WAL append, checkpoint, settled rename, and delete', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-invalidate-')
    const dbPath = join(dir, 'opencode.db')
    const replacementPath = join(dir, 'replacement.db')
    seedOpenCodeStore(dbPath, {
      v1: [{ id: 'v1-a', timeUpdated: 1_000 }],
      v2: [{ id: 'v2-a', timeUpdated: 1_000 }],
      wal: true
    })
    seedOpenCodeStore(replacementPath, { v1: [{ id: 'v1-replaced', timeUpdated: 9_000 }] })

    expect(await listPaths({ dbPaths: [dbPath] })).toEqual([`${dbPath}#v1-a`])
    const directWriter = new SyncDatabase(dbPath)
    try {
      directWriter.exec("INSERT INTO session VALUES ('v1-b', NULL, '/repo/a', 2000, 2000, NULL)")
    } finally {
      directWriter.close()
    }
    expect(await listPaths({ dbPaths: [dbPath] })).toEqual([`${dbPath}#v1-b`, `${dbPath}#v1-a`])

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    await listViaDispatch({ dbPaths: [dbPath] })
    await listViaDispatch({ dbPaths: [dbPath], agent: 'opencode2' })
    await storedIdsViaDispatch(dbPath, ['v1-a', 'v1-wal', 'v2-wal'])

    vi.useRealTimers()
    const walWriter = new SyncDatabase(dbPath)
    try {
      walWriter.exec(`
        PRAGMA wal_autocheckpoint = 0;
        INSERT INTO session VALUES ('v1-wal', NULL, '/repo/a', 3000, 3000, NULL);
        INSERT INTO session_v2 VALUES ('v2-wal', NULL, '/repo/a', 3000, 3000, NULL);
      `)
      expect(await listPaths({ dbPaths: [dbPath] })).toEqual([
        `${dbPath}#v1-wal`,
        `${dbPath}#v1-b`,
        `${dbPath}#v1-a`
      ])
      expect(await listPaths({ dbPaths: [dbPath], agent: 'opencode2' })).toEqual([
        `${dbPath}#v2-wal`,
        `${dbPath}#v2-a`
      ])
      expect(await storedIdsViaDispatch(dbPath, ['v1-a', 'v1-wal', 'v2-wal'])).toEqual([
        'v1-a',
        'v1-wal',
        'v2-wal'
      ])

      // Re-warm settled cache with active WAL before checkpoint.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
      await listViaDispatch({ dbPaths: [dbPath] })
      walWriter.pragma('wal_checkpoint(TRUNCATE)')
    } finally {
      walWriter.close()
    }
    expect(await listPaths({ dbPaths: [dbPath] })).toEqual([
      `${dbPath}#v1-wal`,
      `${dbPath}#v1-b`,
      `${dbPath}#v1-a`
    ])

    // Re-warm settled cache before settled rename and before delete.
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    await listViaDispatch({ dbPaths: [dbPath] })
    renameSync(replacementPath, dbPath)
    expect(await listPaths({ dbPaths: [dbPath] })).toEqual([`${dbPath}#v1-replaced`])

    await listViaDispatch({ dbPaths: [dbPath] })
    rmSync(dbPath)
    const afterDelete = await listViaDispatch({ dbPaths: [dbPath] })
    expect(afterDelete.candidates).toEqual([])
    expect(afterDelete.issues).toHaveLength(1)
  })

  it.skipIf(process.platform === 'win32')(
    'invalidates warm cache when a symlinked DB receives a WAL write',
    async () => {
      const dir = makeTempDir('orca-opencode-dispatch-symlink-')
      const realDir = join(dir, 'real')
      mkdirSync(realDir)
      const realDb = join(realDir, 'opencode.db')
      const linkDb = join(dir, 'opencode.db')
      seedOpenCodeStore(realDb, { v1: [{ id: 'v1-initial', timeUpdated: 1_000 }], wal: true })
      symlinkSync(realDb, linkDb)

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
      expect(await listPaths({ dbPaths: [linkDb] })).toEqual([`${linkDb}#v1-initial`])
      expect(await storedIdsViaDispatch(linkDb, ['v1-initial', 'v1-wal-link'])).toEqual([
        'v1-initial'
      ])

      const writer = new SyncDatabase(realDb)
      try {
        writer.exec(`
          PRAGMA wal_autocheckpoint = 0;
          INSERT INTO session VALUES ('v1-wal-link', NULL, '/repo/a', 2000, 2000, NULL);
        `)
        expect(await listPaths({ dbPaths: [linkDb] })).toEqual([
          `${linkDb}#v1-wal-link`,
          `${linkDb}#v1-initial`
        ])
        expect(await storedIdsViaDispatch(linkDb, ['v1-initial', 'v1-wal-link'])).toEqual([
          'v1-initial',
          'v1-wal-link'
        ])
      } finally {
        writer.close()
      }
    }
  )

  it('isolates cache keys, preserves multi-DB dedupe/sort, and surfaces opencode2 scope issues with recovery', async () => {
    const dir = makeTempDir('orca-opencode-dispatch-keys-')
    const dbA = join(dir, 'opencode.db')
    const dbB = join(dir, 'opencode-beta.db')
    seedOpenCodeStore(dbA, {
      v1: [
        { id: 'v1-1', timeUpdated: 3_000, directory: '/repo/a' },
        { id: 'v1-2', timeUpdated: 2_000, directory: '/repo/b' },
        { id: 'shared', timeUpdated: 1_000, directory: '/repo/a' }
      ],
      wal: true
    })
    seedOpenCodeStore(dbB, {
      v1: [
        { id: 'shared', timeUpdated: 2_500, directory: '/repo/a' },
        { id: 'b-only', timeUpdated: 1_500, directory: '/repo/b' }
      ],
      wal: true
    })

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 })
    expect(await listPaths({ dbPaths: [dbA], limit: 1 })).toEqual([`${dbA}#v1-1`])
    expect(await listPaths({ dbPaths: [dbA], scopePaths: ['/repo/a'] })).toEqual([
      `${dbA}#v1-1`,
      `${dbA}#shared`
    ])
    expect(await listPaths({ dbPaths: [dbA], scopePaths: ['/repo/b'] })).toEqual([`${dbA}#v1-2`])
    expect(await storedIdsViaDispatch(dbA, ['v1-1'])).toEqual(['v1-1'])
    expect(await storedIdsViaDispatch(dbA, ['v1-2'])).toEqual(['v1-2'])
    expect(await listPaths({ dbPaths: [dbA, dbB] })).toEqual([
      `${dbA}#v1-1`,
      `${dbB}#shared`,
      `${dbA}#v1-2`,
      `${dbB}#b-only`
    ])

    const corruptPath = join(dir, 'opencode-corrupt.db')
    writeFileSync(corruptPath, 'not a sqlite database')
    const corrupt = await listViaDispatch({ dbPaths: [corruptPath], agent: 'opencode2' })
    expect(corrupt.candidates).toEqual([])
    expect(corrupt.issues).toMatchObject([
      {
        agent: 'opencode2',
        kind: 'scope',
        path: corruptPath,
        messageCode: 'openCodeDatabaseUnreadable'
      }
    ])

    rmSync(corruptPath)
    seedOpenCodeStore(corruptPath, { v2: [{ id: 'recovered', timeUpdated: 5_000 }] })
    const recovered = await listViaDispatch({ dbPaths: [corruptPath], agent: 'opencode2' })
    expect(recovered.issues).toEqual([])
    expect(recovered.candidates.map((c) => c.file.path)).toEqual([`${corruptPath}#recovered`])
  })
})
