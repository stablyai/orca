import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { runOpenCodeSharedStoreOp } from '../foreign-sqlite-readers/readers/opencode-shared-store-ops'
import { ManagedDataAccountService } from './service'
import { legacyOpenCodeDatabasePath, sharedOpenCodeDatabasePath } from './opencode-shared-store'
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
      .prepare('SELECT id, integration_id, active, value FROM credential ORDER BY id ASC')
      .all()
      .map((r) => ({
        id: String(r.id),
        integration_id: String(r.integration_id),
        active: Number(r.active),
        value: String(r.value)
      }))
  } finally {
    db.close()
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('OpenCode shared database lifecycle', () => {
  it('bootstraps shared DB, switches A->B->A, isolates disjoint pools, removes only owned rows, and updates snapshot/revision', async () => {
    const [root, srcA, srcB, srcDisjoint] = ['root', 'a', 'b', 'c'].map((n) =>
      makeTempDir(`orca-oc-${n}-`)
    )
    createOpenCodeDb(srcA, [
      {
        id: 'crd_a',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'key-a' }
      }
    ])
    createOpenCodeDb(srcB, [
      {
        id: 'crd_b',
        integrationId: 'openai',
        label: 'b@example.test',
        value: { type: 'key', key: 'key-b' }
      }
    ])
    createOpenCodeDb(srcDisjoint, [
      {
        id: 'crd_c',
        integrationId: 'anthropic',
        label: 'c@example.test',
        value: { type: 'key', key: 'key-c' }
      }
    ])

    const service = new ManagedDataAccountService(root, undefined, runOpenCodeSharedStoreOp)
    const rev0 = service.revision
    const afterA = await service.add('opencode', srcA, 'Account A')
    const idA = afterA.accounts[0]!.id
    expect(service.revision).toBeGreaterThan(rev0)
    expect(service.snapshot('opencode').activeAccountId).toBe(idA)
    expect(afterA.accounts[0]?.credentialIds).toEqual(['crd_a'])

    const afterB = await service.add('opencode', srcB, 'Account B')
    const idB = afterB.accounts[1]!.id
    const sharedDb = sharedOpenCodeDatabasePath(root)
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_b'])

    // Disjoint integration pool stays isolated in its own legacy directory.
    const afterC = await service.add('opencode', srcDisjoint, 'Account C')
    const idC = afterC.accounts[2]!.id
    expect(afterC.accounts[2]?.credentialIds).toBeUndefined()
    expect(existsSync(legacyOpenCodeDatabasePath(root, idC))).toBe(true)

    // Switch back to A and verify shared resume env + transcript discovery includes both shared and legacy C.
    await service.select('opencode', idA)
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_a'])
    expect(service.transcriptEnvironments('opencode').map((e) => e.XDG_DATA_HOME)).toEqual([
      join(root, 'opencode', 'shared', 'data'),
      join(root, 'opencode', idC.toLowerCase(), 'data')
    ])
    expect(
      managedDataAccountResumeEnv({
        agent: 'opencode2',
        filePath: '/tmp/managed-data-accounts/opencode/shared/data/opencode/opencode.db'
      })
    ).toEqual({ [MANAGED_DATA_ACCOUNT_RESUME_ENV]: SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID })

    // Removing B deletes only B's credential row from shared DB.
    await service.remove('opencode', idB)
    expect(readActiveRows(sharedDb).map((r) => r.id)).toEqual(['crd_a'])
  })

  it('Gap 1: failed registry write leaves A active in SQLite; startup recovers interrupted enrollment or refuses launch', async () => {
    const [root, srcA, srcB] = ['root', 'a', 'b'].map((n) => makeTempDir(`orca-oc-g1-${n}-`))
    createOpenCodeDb(srcA, [
      {
        id: 'crd_a',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'key-a' }
      }
    ])
    createOpenCodeDb(srcB, [
      {
        id: 'crd_b',
        integrationId: 'openai',
        label: 'b@example.test',
        value: { type: 'key', key: 'key-b' }
      }
    ])

    const blockedDir = join(root, 'blocked-reg-dir')
    mkdirSync(blockedDir, { recursive: true })
    let failRegistryWrite = false
    const runner: typeof runOpenCodeSharedStoreOp = (op) =>
      failRegistryWrite && 'registryWrite' in op && op.registryWrite
        ? runOpenCodeSharedStoreOp({
            ...op,
            registryWrite: { ...op.registryWrite, path: blockedDir }
          })
        : runOpenCodeSharedStoreOp(op)

    const service = new ManagedDataAccountService(root, undefined, runner)
    const afterA = await service.add('opencode', srcA, 'Account A')
    const idA = afterA.accounts[0]!.id
    const afterB = await service.add('opencode', srcB, 'Account B')
    const idB = afterB.accounts[1]!.id
    await service.select('opencode', idA)

    const sharedDb = sharedOpenCodeDatabasePath(root)
    // Failed registryWrite inside the worker's SQLite transaction rolls back B so A stays active.
    failRegistryWrite = true
    try {
      await expect(service.select('opencode', idB)).rejects.toThrow()
    } finally {
      failRegistryWrite = false
    }
    expect(service.list('opencode').activeAccountId).toBe(idA)
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_a'])

    // Interrupted enrollment: accounts.json says A is active in shared DB, but A's row is missing from shared DB.
    const db = new SyncDatabase(sharedDb)
    try {
      db.prepare('DELETE FROM credential WHERE id = ?').run('crd_a')
    } finally {
      db.close()
    }
    // Without legacy DB, startup records an error and shared launch/ready refuses.
    const brokenRestart = new ManagedDataAccountService(root, undefined, runOpenCodeSharedStoreOp)
    await expect(brokenRestart.ensureSharedOpenCodeReady()).rejects.toThrow(/missing/i)
    await expect(brokenRestart.reserveOpenCodeStore('shared')).rejects.toThrow(/missing/i)

    // With A's owned legacy DB present, startup recovers A into shared DB and activates it.
    createOpenCodeDb(join(root, 'opencode', idA.toLowerCase(), 'data'), [
      {
        id: 'crd_a',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'key-a' }
      }
    ])
    const recovered = new ManagedDataAccountService(root, undefined, runOpenCodeSharedStoreOp)
    await expect(recovered.ensureSharedOpenCodeReady()).resolves.toMatchObject({
      activeAccountId: idA
    })
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_a'])
  })

  it('Gap 2: enforces legacy/shared mutual exclusion before switch and launch, and syncs newer shared token on legacy reserve', async () => {
    const [root, srcA, srcB] = ['root', 'a', 'b'].map((n) => makeTempDir(`orca-oc-g2-${n}-`))
    createOpenCodeDb(srcA, [
      {
        id: 'crd_a',
        integrationId: 'openai',
        label: 'a@example.test',
        value: { type: 'key', key: 'key-a' }
      }
    ])
    createOpenCodeDb(srcB, [
      {
        id: 'crd_b',
        integrationId: 'openai',
        label: 'b@example.test',
        value: { type: 'key', key: 'key-b-v1' },
        timeUpdated: 1000
      }
    ])

    const service = new ManagedDataAccountService(root, undefined, runOpenCodeSharedStoreOp)
    const idA = (await service.add('opencode', srcA, 'Account A')).accounts[0]!.id
    const idB = (await service.add('opencode', srcB, 'Account B')).accounts[1]!.id
    // Give B an older legacy DB alongside its shared enrollment.
    const legDbB = createOpenCodeDb(
      join(root, 'opencode', idB.toLowerCase(), 'data'),
      [
        {
          id: 'crd_b',
          integrationId: 'openai',
          label: 'b@example.test',
          value: { type: 'key', key: 'key-b-v1' },
          timeUpdated: 1000
        }
      ],
      true
    )
    // Simulate a newer OAuth/token update in shared DB for B.
    const sharedDb = sharedOpenCodeDatabasePath(root)
    const db = new SyncDatabase(sharedDb)
    try {
      db.prepare('UPDATE credential SET value = ?, time_updated = ? WHERE id = ?').run(
        JSON.stringify({ type: 'key', key: 'key-b-v2' }),
        5000,
        'crd_b'
      )
    } finally {
      db.close()
    }

    // While shared is active on B, launching legacy B is refused.
    const releaseShared = await service.reserveOpenCodeStore('shared')
    await expect(service.reserveOpenCodeStore('legacy', idB)).rejects.toThrow(
      /shared OpenCode is active/i
    )

    // Switch shared to A; now reserving legacy B succeeds AND syncs newer shared value (key-b-v2) back to legacy B!
    await service.select('opencode', idA)
    const releaseLegacyB = await service.reserveOpenCodeStore('legacy', idB)
    expect(readActiveRows(legDbB)[0]?.value).toBe(JSON.stringify({ type: 'key', key: 'key-b-v2' }))

    // While legacy B is live, switching shared A -> B is refused BEFORE touching SQLite or accounts.json!
    await expect(service.select('opencode', idB)).rejects.toThrow(/running legacy session/i)
    expect(service.list('opencode').activeAccountId).toBe(idA)
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_a'])

    // Once legacy B exits, switching A -> B succeeds.
    releaseLegacyB()
    await service.select('opencode', idB)
    expect(
      readActiveRows(sharedDb)
        .filter((r) => r.active === 1)
        .map((r) => r.id)
    ).toEqual(['crd_b'])
    releaseShared()

    // Ensure System (activeAccountId: null) stays untouched.
    await service.select('opencode', null)
    expect(service.launchEnvironment('opencode')).toEqual({})
  })
})
