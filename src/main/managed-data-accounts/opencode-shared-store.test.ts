import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { setOpenCodeSharedStoreRunnerForTests } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { runOpenCodeSharedStoreOp } from '../foreign-sqlite-readers/readers/opencode-shared-store-ops'
import { ManagedDataAccountService } from './service'
import {
  reconcileLegacyAndSharedCredentials,
  sharedOpenCodeDatabasePath
} from './opencode-shared-store'
import { readOpenCodeGoStoredCredential } from '../foreign-sqlite-readers/readers/opencode-go-credential'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID,
  managedDataAccountResumeEnv
} from '../../shared/agent-launch/environment/managed-data-account-resume'

const tempDirs: string[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createOpenCodeDb(
  dataHome: string,
  rows: {
    id: string
    integrationId: string
    label: string
    value: Record<string, unknown>
    active?: number
    timeUpdated?: number
  }[],
  withSession = false
): string {
  const dbDir = join(dataHome, 'opencode')
  mkdirSync(dbDir, { recursive: true, mode: 0o700 })
  const dbPath = join(dbDir, 'opencode.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY);
      CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, label TEXT NOT NULL, value TEXT NOT NULL, connector_id TEXT, method_id TEXT, active INTEGER, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);`)
    if (withSession) {
      db.prepare('INSERT INTO session (id) VALUES (?)').run('ses_legacy_001')
    }
    const ins = db.prepare(
      'INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    for (const r of rows) {
      ins.run(
        r.id,
        r.integrationId,
        r.label,
        JSON.stringify(r.value),
        r.active ?? 1,
        1_700_000_000_000,
        r.timeUpdated ?? 1_700_000_000_000
      )
    }
  } finally {
    db.close()
  }
  return dbPath
}

function readActiveRows(dbPath: string) {
  const db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true })
  try {
    return db
      .prepare('SELECT id, integration_id, active FROM credential ORDER BY id ASC')
      .all()
      .map((r) => ({
        id: String(r.id),
        integration_id: String(r.integration_id),
        active: Number(r.active)
      }))
  } finally {
    db.close()
  }
}

beforeEach(() => {
  setOpenCodeSharedStoreRunnerForTests(runOpenCodeSharedStoreOp)
})

afterEach(() => {
  setOpenCodeSharedStoreRunnerForTests(undefined)
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('OpenCode shared database lifecycle', () => {
  it('bootstraps shared DB, switches active rows A->B->A, isolates disjoint pools, scopes Go reads, and removes only owned rows', async () => {
    const [root, srcA, srcB, srcDisjoint, srcDup] = ['root', 'a', 'b', 'c', 'dup'].map((n) =>
      makeTempDir(`orca-oc-${n}-`)
    )
    createOpenCodeDb(srcA, [
      {
        id: 'crd_a_openai',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'key-a' }
      },
      {
        id: 'crd_a_go',
        integrationId: 'opencode-go',
        label: 'a@example.test',
        value: { type: 'key', key: 'go-a' }
      }
    ])
    createOpenCodeDb(srcB, [
      {
        id: 'crd_b_openai',
        integrationId: 'openai',
        label: 'b@example.test',
        value: { type: 'key', key: 'key-b' }
      },
      {
        id: 'crd_b_go',
        integrationId: 'opencode-go',
        label: 'b@example.test',
        value: { type: 'key', key: 'go-b' }
      }
    ])
    createOpenCodeDb(srcDisjoint, [
      {
        id: 'crd_c_anth',
        integrationId: 'anthropic',
        label: 'c@example.test',
        value: { type: 'key', key: 'key-c' }
      }
    ])
    createOpenCodeDb(srcDup, [
      {
        id: 'crd_a_openai',
        integrationId: 'openai',
        label: 'dup@example.test',
        value: { type: 'key', key: 'key-dup' }
      },
      {
        id: 'crd_dup_go',
        integrationId: 'opencode-go',
        label: 'dup@example.test',
        value: { type: 'key', key: 'go-dup' }
      }
    ])

    const service = new ManagedDataAccountService(root)
    const idA = (await service.add('opencode', srcA, 'Account A')).activeAccountId!
    const idB = (await service.add('opencode', srcB, 'Account B')).activeAccountId!
    const sharedDb = sharedOpenCodeDatabasePath(root)
    expect(existsSync(sharedDb)).toBe(true)

    expect(readActiveRows(sharedDb)).toEqual([
      { id: 'crd_a_go', integration_id: 'opencode-go', active: 0 },
      { id: 'crd_a_openai', integration_id: 'openai', active: 0 },
      { id: 'crd_b_go', integration_id: 'opencode-go', active: 1 },
      { id: 'crd_b_openai', integration_id: 'openai', active: 1 }
    ])
    expect(readOpenCodeGoStoredCredential(sharedDb, ['crd_b_openai', 'crd_b_go'])).toEqual({
      status: 'found',
      integration: 'opencode-go',
      key: 'go-b'
    })
    expect(readOpenCodeGoStoredCredential(sharedDb, ['crd_b_openai'])).toEqual({
      status: 'missing'
    })

    await service.select('opencode', idA)
    expect(readActiveRows(sharedDb).find((r) => r.id === 'crd_a_openai')?.active).toBe(1)
    expect(readActiveRows(sharedDb).find((r) => r.id === 'crd_b_openai')?.active).toBe(0)
    await service.select('opencode', idB)
    expect(readActiveRows(sharedDb).find((r) => r.id === 'crd_b_openai')?.active).toBe(1)

    await expect(service.add('opencode', srcDup, 'Dup')).rejects.toThrow(/collides/i)

    const stateC = await service.add('opencode', srcDisjoint, 'Account C')
    expect(
      stateC.accounts.find((a) => a.id === stateC.activeAccountId)?.credentialIds
    ).toBeUndefined()
    expect(readActiveRows(sharedDb).some((r) => r.id === 'crd_c_anth')).toBe(false)

    await service.select('opencode', null)
    expect(service.launchEnvironment('opencode')).toEqual({})

    await service.remove('opencode', idA)
    expect(readActiveRows(sharedDb).map((r) => r.id)).toEqual(['crd_b_go', 'crd_b_openai'])
    await service.remove('opencode', idB)
    expect(readActiveRows(sharedDb)).toEqual([])
    expect(
      service
        .transcriptEnvironments('opencode')
        .some((e) => e.XDG_DATA_HOME.includes('/shared/data'))
    ).toBe(true)
  })

  it('reconciles renewable OAuth rotation between legacy and shared DBs and refuses ambiguous equal-timestamp conflicts', async () => {
    const legDb = createOpenCodeDb(
      makeTempDir('orca-oc-leg-'),
      [
        {
          id: 'crd_oauth_1',
          integrationId: 'openai',
          label: 'a@example.test',
          value: { type: 'oauth', access: 'tok-v2', refresh: 'ref-v2', expires: 9999 },
          timeUpdated: 2000
        }
      ],
      true
    )
    const shDb = createOpenCodeDb(makeTempDir('orca-oc-sh-'), [
      {
        id: 'crd_oauth_1',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'oauth', access: 'tok-v1', refresh: 'ref-v1', expires: 5000 },
        timeUpdated: 1000
      }
    ])

    await reconcileLegacyAndSharedCredentials(legDb, shDb, ['openai'], ['crd_oauth_1'])
    const dbCheck = new SyncDatabase(shDb, { readonly: true, fileMustExist: true })
    const row = dbCheck.prepare('SELECT value FROM credential WHERE id = ?').get('crd_oauth_1')
    expect(JSON.parse(String(row?.value)).access).toBe('tok-v2')
    dbCheck.close()

    const dbMut = new SyncDatabase(legDb)
    dbMut
      .prepare('UPDATE credential SET value = ?, time_updated = 2000 WHERE id = ?')
      .run(
        JSON.stringify({ type: 'oauth', access: 'tok-conflict', refresh: 'ref', expires: 9999 }),
        'crd_oauth_1'
      )
    dbMut.close()
    await expect(
      reconcileLegacyAndSharedCredentials(legDb, shDb, ['openai'], ['crd_oauth_1'])
    ).rejects.toThrow(/conflict/i)
  })

  it('recognizes shared OpenCode paths in resume env and reconciles active credential on startup after a crash', async () => {
    expect(
      managedDataAccountResumeEnv({
        agent: 'opencode2',
        filePath:
          '/home/u/.config/orca/managed-data-accounts/opencode/shared/data/opencode/opencode.db'
      })
    ).toEqual({ [MANAGED_DATA_ACCOUNT_RESUME_ENV]: SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID })

    const root = makeTempDir('orca-oc-loc-')
    const srcA = makeTempDir('orca-oc-loc-a-')
    const srcB = makeTempDir('orca-oc-loc-b-')
    createOpenCodeDb(srcA, [
      {
        id: 'crd_a',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'k-a' }
      }
    ])
    createOpenCodeDb(srcB, [
      {
        id: 'crd_b',
        integrationId: 'openai',
        label: 'b@example.test',
        value: { type: 'key', key: 'k-b' }
      }
    ])
    const service = new ManagedDataAccountService(root)
    await service.add('opencode', srcA, 'A')
    const addedB = await service.add('opencode', srcB, 'B')
    const dbPath = sharedOpenCodeDatabasePath(root)

    // Simulate a crash where accounts.json selected B but SQLite still had A active.
    const dbMut = new SyncDatabase(dbPath)
    dbMut.exec("UPDATE credential SET active = CASE WHEN id = 'crd_a' THEN 1 ELSE 0 END")
    dbMut.close()

    const restarted = new ManagedDataAccountService(root)
    await restarted.ensureSharedOpenCodeReady()
    expect(restarted.list('opencode').activeAccountId).toBe(addedB.activeAccountId)
    const dbCheck = new SyncDatabase(dbPath, { readonly: true })
    expect(String(dbCheck.prepare('SELECT id FROM credential WHERE active = 1').get()?.id)).toBe(
      'crd_b'
    )
    dbCheck.close()
  })
})
