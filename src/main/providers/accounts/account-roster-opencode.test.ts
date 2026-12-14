import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ManagedDataAccountService } from '../../managed-data-accounts/service'
import SyncDatabase from '../../sqlite/sync-database'
import {
  captureIntoPendingDataProfile,
  importOpenCodeProfilesV1,
  projectOpenCodeFilteredKeysV1,
  type OpenCodeOfflineImporter
} from './account-roster-opencode'

const roots: string[] = []
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-copy-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

const ID_1 = 'aaaaaaaa-1111-4111-8111-111111111111'
const ID_2 = 'bbbbbbbb-2222-4222-8222-222222222222'

function seedOpenCodeDb(
  dbPath: string,
  rows: [string, string, number, number][],
  withSession = false
) {
  mkdirSync(join(dbPath, '..'), { recursive: true, mode: 0o700 })
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(
      'CREATE TABLE session (id TEXT PRIMARY KEY); CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, value TEXT, active INTEGER, created_at INTEGER);'
    )
    if (withSession) {
      db.prepare('INSERT INTO session (id) VALUES (?)').run('s1')
    }
    const stmt = db.prepare(
      'INSERT INTO credential (id, integration_id, value, active, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    rows.forEach(([intId, val, active, created], i) =>
      stmt.run(`r${i}`, intId, val, active, created)
    )
  } finally {
    db.close()
  }
}

describe('PR 5 data pending records, local capture, and OpenCode filtered keys', () => {
  it('projects only active key/api credentials (normalizing api->key), excludes inactive/OAuth/wellknown, and rejects conversation DBs', async () => {
    const srcRoot = makeRoot()
    const svc = new ManagedDataAccountService(srcRoot)
    const dbPath = join(srcRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db')
    seedOpenCodeDb(dbPath, [
      ['openai', JSON.stringify({ type: 'key', key: 'active-key-1' }), 1, 200],
      ['openai', JSON.stringify({ type: 'key', key: 'inactive-key-canary' }), 0, 100],
      ['anthropic', JSON.stringify({ type: 'api', key: 'legacy-api-key' }), 1, 200],
      [
        'github',
        JSON.stringify({ type: 'oauth', access: 'oauth-canary', refresh: 'r', expires: 1 }),
        1,
        200
      ],
      ['custom', JSON.stringify({ type: 'wellknown', key: 'wk', token: 'wk-canary' }), 1, 200]
    ])
    await svc.runRosterOp(async ({ persist }) =>
      persist('opencode', {
        accounts: [
          {
            id: ID_1,
            label: 'Work OC',
            integrations: ['openai', 'anthropic', 'github'],
            createdAt: 100
          }
        ],
        activeAccountId: ID_1
      })
    )

    const projected = await projectOpenCodeFilteredKeysV1({ service: svc })
    expect(projected?.accounts).toEqual([
      {
        id: ID_1,
        label: 'Work OC',
        paused: false,
        keys: [
          { integrationId: 'openai', key: 'active-key-1' },
          { integrationId: 'anthropic', key: 'legacy-api-key' }
        ],
        missingIntegrations: ['github', 'custom']
      }
    ])
    expect(JSON.stringify(projected)).not.toMatch(/inactive-key-canary|oauth-canary|wk-canary/)

    // Conversation DB is rejected.
    const convRoot = makeRoot()
    const convSvc = new ManagedDataAccountService(convRoot)
    seedOpenCodeDb(
      join(convRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db'),
      [['openai', JSON.stringify({ type: 'key', key: 'k' }), 1, 100]],
      true
    )
    await convSvc.runRosterOp(async ({ persist }) =>
      persist('opencode', {
        accounts: [{ id: ID_1, label: 'Conv', integrations: ['openai'], createdAt: 100 }],
        activeAccountId: ID_1
      })
    )
    await expect(projectOpenCodeFilteredKeysV1({ service: convSvc })).rejects.toThrow(
      /conversation/
    )
  })

  it('imports filtered keys via isolated offline stdin importer, leaves pending when importer missing, guards pending launch/select, and fills in place on retry or local capture', async () => {
    const dstRoot = makeRoot()
    const svc = new ManagedDataAccountService(dstRoot)
    const capturedStdin: string[] = []
    const capturedEnv: Record<string, string>[] = []

    // 1. Missing importer leaves profile pending; cannot select/launch or clear signedOutAt.
    const missing = await importOpenCodeProfilesV1(
      {
        accounts: [
          {
            id: ID_1,
            label: 'Work OC',
            paused: false,
            keys: [{ integrationId: 'openai', key: 'active-key-1' }],
            missingIntegrations: ['github']
          }
        ],
        selectedIndex: 0
      },
      {
        service: svc,
        now: () => 5000,
        runImporter: async () => ({ ok: false, unavailable: true })
      }
    )
    expect(missing.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: true,
      reason: 'importerUnavailable',
      missingIntegrations: ['github']
    })
    expect(svc.list('opencode').activeAccountId).toBeNull()
    expect(svc.launchEnvironment('opencode')).toEqual({})
    await expect(svc.select('opencode', ID_1)).rejects.toThrow(/needs sign-in/i)
    expect(() => svc.environmentForAccount('opencode', ID_1)).toThrow(/needs sign-in/i)
    await svc.markSignedOut('opencode', ID_1, undefined)
    expect(svc.list('opencode').accounts[0].signedOutAt).toBe(5000)

    // 2. Same-ID retry with working offline importer inspects stdin + fills pending profile in place.
    const workingImporter: OpenCodeOfflineImporter = async ({ dataHome, stdinJson, env }) => {
      capturedStdin.push(stdinJson)
      capturedEnv.push(env)
      const entries = JSON.parse(stdinJson) as {
        integration_id: string
        type: string
        key: string
      }[]
      seedOpenCodeDb(
        join(dataHome, 'opencode', 'opencode.db'),
        entries.map((e) => [e.integration_id, JSON.stringify({ type: e.type, key: e.key }), 1, 100])
      )
      return { ok: true }
    }
    const retry = await importOpenCodeProfilesV1(
      {
        accounts: [
          {
            id: ID_1,
            label: 'Work OC',
            paused: false,
            keys: [
              { integrationId: 'openai', key: 'active-key-1' },
              { integrationId: 'anthropic', key: 'legacy-api-key' }
            ]
          }
        ]
      },
      { service: svc, runImporter: workingImporter }
    )
    expect(retry.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: false,
      targetAccountId: ID_1
    })
    expect(JSON.parse(capturedStdin[0])).toEqual([
      { integration_id: 'openai', type: 'key', key: 'active-key-1' },
      { integration_id: 'anthropic', type: 'key', key: 'legacy-api-key' }
    ])
    expect(capturedEnv[0].OPENCODE_AUTH_CONTENT).toBe('')
    expect(svc.list('opencode').accounts[0].integrations).toEqual(['openai', 'anthropic'])
    expect(svc.list('opencode').accounts[0].signedOutAt).toBeUndefined()
    await svc.select('opencode', ID_1)
    expect(svc.list('opencode').activeAccountId).toBe(ID_1)

    // 3. OAuth-only profile lands pending; interrupted local capture leaves it pending, valid local capture completes it in place.
    await importOpenCodeProfilesV1(
      { accounts: [{ id: ID_2, label: 'OAuth OC', paused: false, keys: [] }] },
      { service: svc, now: () => 6000 }
    )
    const badSrc = makeRoot()
    await expect(captureIntoPendingDataProfile(svc, 'opencode', ID_2, badSrc)).rejects.toThrow()
    expect(svc.list('opencode').accounts[1].signedOutAt).toBe(6000)
    expect(existsSync(join(dstRoot, 'opencode', ID_2, 'data'))).toBe(false)

    const goodSrc = makeRoot()
    seedOpenCodeDb(join(goodSrc, 'opencode', 'opencode.db'), [
      [
        'github',
        JSON.stringify({ type: 'oauth', access: 'local-tok', refresh: 'r', expires: 1 }),
        1,
        100
      ]
    ])
    await captureIntoPendingDataProfile(svc, 'opencode', ID_2, goodSrc)
    expect(svc.list('opencode').accounts[1].integrations).toEqual(['github'])
    expect(svc.list('opencode').accounts[1].signedOutAt).toBeUndefined()
  })

  it('enforces 64-profile capacity limit', async () => {
    const dstRoot = makeRoot()
    const svc = new ManagedDataAccountService(dstRoot)
    const full = Array.from({ length: 64 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      label: `P${i}`,
      integrations: ['openai'],
      createdAt: 100
    }))
    await svc.runRosterOp(async ({ persist }) =>
      persist('opencode', { accounts: full, activeAccountId: full[0].id })
    )
    const res = await importOpenCodeProfilesV1(
      { accounts: [{ id: ID_1, label: 'Over Cap', paused: false, keys: [] }] },
      { service: svc }
    )
    expect(res.outcomes[0]).toMatchObject({ status: 'skipped', reason: 'capacityReached' })
  })
})
