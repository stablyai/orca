import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { handleForeignSqliteReaderRequest } from '../foreign-sqlite-reader-dispatch'
import {
  parseOpenCodeSharedStoreReply,
  type OpenCodeSharedStoreReply
} from '../foreign-sqlite-reader-protocol'
import type { OpenCodeCapturedCredential } from '../../managed-data-accounts/credential-capture'
import type { OpenCodeSharedStoreOp } from './opencode-shared-store-ops'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createOpenCodeDb(
  dataHome: string,
  rows: readonly (OpenCodeCapturedCredential & { active?: number })[],
  options?: { withSession?: boolean }
): string {
  const dir = join(dataHome, 'opencode')
  mkdirSync(dir, { recursive: true })
  const dbPath = join(dir, 'opencode.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY);
      CREATE TABLE credential (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL,
        label TEXT NOT NULL,
        value TEXT NOT NULL,
        connector_id TEXT,
        method_id TEXT,
        active INTEGER NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL
      );
    `)
    if (options?.withSession) {
      db.prepare('INSERT INTO session (id) VALUES (?)').run('sess_1')
    }
    const ins = db.prepare(
      'INSERT INTO credential (id, integration_id, label, value, connector_id, method_id, active, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    for (const r of rows) {
      ins.run(
        r.id,
        r.integrationId,
        r.label,
        r.value,
        r.connectorId,
        r.methodId,
        r.active ?? 1,
        r.timeCreated,
        r.timeUpdated
      )
    }
  } finally {
    db.close()
  }
  return dbPath
}

function readActiveIds(dbPath: string): Record<string, string> {
  const db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true })
  try {
    const rows = db
      .prepare('SELECT id, integration_id FROM credential WHERE active = 1 ORDER BY integration_id')
      .all()
    const out: Record<string, string> = {}
    for (const r of rows) {
      out[String(r.integration_id)] = String(r.id)
    }
    return out
  } finally {
    db.close()
  }
}

async function dispatchSharedStore(
  payload: OpenCodeSharedStoreOp
): Promise<OpenCodeSharedStoreReply> {
  const res = await handleForeignSqliteReaderRequest({
    id: 1,
    kind: 'openCodeSharedStore',
    payload
  })
  expect(res.ok).toBe(true)
  if (!res.ok) {
    throw new Error(res.error)
  }
  const parsed = parseOpenCodeSharedStoreReply(res.value)
  if (!parsed) {
    throw new Error('Unexpected openCodeSharedStore reply shape')
  }
  return parsed
}

const rowA1: OpenCodeCapturedCredential = {
  id: 'cred_a_openai',
  integrationId: 'openai',
  label: 'Account A',
  value: JSON.stringify({ type: 'api', key: 'sk-a-openai' }),
  connectorId: null,
  methodId: null,
  timeCreated: 1000,
  timeUpdated: 1000
}
const rowA2: OpenCodeCapturedCredential = {
  id: 'cred_a_go',
  integrationId: 'opencode-go',
  label: 'Account A Go',
  value: JSON.stringify({ type: 'key', key: 'sk-a-go' }),
  connectorId: null,
  methodId: null,
  timeCreated: 1000,
  timeUpdated: 1000
}
const rowB1: OpenCodeCapturedCredential = {
  id: 'cred_b_openai',
  integrationId: 'openai',
  label: 'Account B',
  value: JSON.stringify({ type: 'api', key: 'sk-b-openai' }),
  connectorId: null,
  methodId: null,
  timeCreated: 2000,
  timeUpdated: 2000
}
const rowB2: OpenCodeCapturedCredential = {
  id: 'cred_b_go',
  integrationId: 'opencode-go',
  label: 'Account B Go',
  value: JSON.stringify({ type: 'key', key: 'sk-b-go' }),
  connectorId: null,
  methodId: null,
  timeCreated: 2000,
  timeUpdated: 2000
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('opencode-shared-store-ops via worker dispatch', () => {
  it('flips A -> B -> A across two integrations, scopes Go reader, and rolls back on missing second ID', async () => {
    const root = makeTempDir('orca-oc-ops-')
    const dbPath = createOpenCodeDb(join(root, 'shared'), [rowA1, rowA2])
    const regPath = join(root, 'accounts.json')

    const imp = await dispatchSharedStore({
      op: 'import',
      dbPath,
      rows: [rowB1, rowB2],
      ownedIds: [rowA1.id, rowA2.id],
      registryWrite: { path: regPath, nextContent: '{"active":"B"}' }
    })
    expect(imp).toEqual({ ok: true, rows: null })
    expect(readActiveIds(dbPath)).toEqual({ openai: 'cred_b_openai', 'opencode-go': 'cred_b_go' })
    expect(readFileSync(regPath, 'utf8')).toBe('{"active":"B"}')

    // Go reader scoped by credentialIds reads only the mapped account's row (and [] returns missing).
    const goEmpty = await handleForeignSqliteReaderRequest({
      id: 2,
      kind: 'openCodeGoCredential',
      dbPath,
      credentialIds: []
    })
    expect(goEmpty).toEqual({ id: 2, ok: true, value: { status: 'missing' } })
    const goB = await handleForeignSqliteReaderRequest({
      id: 3,
      kind: 'openCodeGoCredential',
      dbPath,
      credentialIds: [rowB1.id, rowB2.id]
    })
    expect(goB).toEqual({
      id: 3,
      ok: true,
      value: { status: 'found', integration: 'opencode-go', key: 'sk-b-go' }
    })

    // Missing second ID rolls back the entire transaction so B stays active on both integrations.
    const badAct = await dispatchSharedStore({
      op: 'activate',
      dbPath,
      integrations: ['openai', 'opencode-go'],
      credentialIds: [rowA1.id, 'cred_missing'],
      registryWrite: { path: regPath, nextContent: '{"active":"A"}', prevContent: '{"active":"B"}' }
    })
    expect(badAct.ok).toBe(false)
    expect(readActiveIds(dbPath)).toEqual({ openai: 'cred_b_openai', 'opencode-go': 'cred_b_go' })
    expect(readFileSync(regPath, 'utf8')).toBe('{"active":"B"}')

    // Valid B -> A flip updates both integrations and the registry atomically.
    const actA = await dispatchSharedStore({
      op: 'activate',
      dbPath,
      integrations: ['openai', 'opencode-go'],
      credentialIds: [rowA1.id, rowA2.id],
      registryWrite: { path: regPath, nextContent: '{"active":"A"}', prevContent: '{"active":"B"}' }
    })
    expect(actA).toEqual({ ok: true, rows: null })
    expect(readActiveIds(dbPath)).toEqual({ openai: 'cred_a_openai', 'opencode-go': 'cred_a_go' })
    expect(readFileSync(regPath, 'utf8')).toBe('{"active":"A"}')
    const goAAfter = await handleForeignSqliteReaderRequest({
      id: 4,
      kind: 'openCodeGoCredential',
      dbPath,
      credentialIds: [rowA1.id, rowA2.id]
    })
    expect(goAAfter).toEqual({
      id: 4,
      ok: true,
      value: { status: 'found', integration: 'opencode-go', key: 'sk-a-go' }
    })
  })

  it('rolls back SQLite when registryWrite fails so B is never left active', async () => {
    const root = makeTempDir('orca-oc-regfail-')
    const dbPath = createOpenCodeDb(join(root, 'shared'), [rowA1, { ...rowB1, active: 0 }])
    // Target path is an existing directory, causing writeSecureFile to fail inside withDbTx.
    const blockedRegPath = join(root, 'blocked-accounts-dir')
    mkdirSync(blockedRegPath, { recursive: true })

    const failedActivate = await dispatchSharedStore({
      op: 'activate',
      dbPath,
      integrations: ['openai'],
      credentialIds: [rowB1.id],
      registryWrite: { path: blockedRegPath, nextContent: '{"active":"B"}' }
    })
    expect(failedActivate.ok).toBe(false)
    expect(readActiveIds(dbPath)).toEqual({ openai: 'cred_a_openai' })

    const failedImport = await dispatchSharedStore({
      op: 'import',
      dbPath,
      rows: [{ ...rowB2, id: 'cred_c_go' }],
      ownedIds: [rowA1.id, rowB1.id],
      registryWrite: { path: blockedRegPath, nextContent: '{"active":"C"}' }
    })
    expect(failedImport.ok).toBe(false)
    expect(readActiveIds(dbPath)).toEqual({ openai: 'cred_a_openai' })
  })

  it('rejects owned-ID collisions, conversation snapshots, and equal-timestamp conflicts; reconciles newer', async () => {
    const root = makeTempDir('orca-oc-rec-')
    const sharedDb = createOpenCodeDb(join(root, 'shared'), [rowA1])
    const collision = await dispatchSharedStore({
      op: 'import',
      dbPath: sharedDb,
      rows: [rowA1],
      ownedIds: [rowA1.id]
    })
    expect(collision.ok).toBe(false)

    const dirtySrc = join(root, 'dirty-src')
    createOpenCodeDb(dirtySrc, [rowB1], { withSession: true })
    const dirtySnap = await dispatchSharedStore({
      op: 'snapshot',
      sourceDataHome: dirtySrc,
      destinationDataHome: join(root, 'dirty-dest')
    })
    expect(dirtySnap.ok).toBe(false)
    expect(existsSync(join(root, 'dirty-dest', 'opencode', 'opencode.db'))).toBe(false)

    // Reconcile newer shared -> legacy, and reject equal-timestamp different-value conflict.
    const newerShared = {
      ...rowA1,
      value: JSON.stringify({ type: 'api', key: 'sk-a-newer' }),
      timeUpdated: 5000
    }
    const legDb = createOpenCodeDb(join(root, 'legacy'), [rowA1])
    const shDb2 = createOpenCodeDb(join(root, 'shared2'), [newerShared])
    const rec = await dispatchSharedStore({
      op: 'reconcile',
      legacyDbPath: legDb,
      sharedDbPath: shDb2,
      integrations: ['openai'],
      credentialIds: [rowA1.id]
    })
    expect(rec).toEqual({ ok: true, rows: null })
    const readLeg = await dispatchSharedStore({ op: 'readLegacy', legacyDbPath: legDb })
    expect(readLeg.ok && readLeg.rows?.[0]?.value).toBe(newerShared.value)

    const conflictLeg = createOpenCodeDb(join(root, 'conflict-legacy'), [
      { ...rowA1, value: JSON.stringify({ type: 'api', key: 'sk-conflict' }), timeUpdated: 5000 }
    ])
    const conflict = await dispatchSharedStore({
      op: 'reconcile',
      legacyDbPath: conflictLeg,
      sharedDbPath: shDb2,
      integrations: ['openai'],
      credentialIds: [rowA1.id]
    })
    expect(conflict.ok).toBe(false)
  })
})
