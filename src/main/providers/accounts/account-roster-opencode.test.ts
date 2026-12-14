import { existsSync, lstatSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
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
import { importDevinStaticProfilesV1 } from './account-roster-static-keys'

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
  opts?: { withSession?: boolean; legacyNoActive?: boolean }
) {
  mkdirSync(join(dbPath, '..'), { recursive: true, mode: 0o700 })
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(
      opts?.legacyNoActive
        ? 'CREATE TABLE session (id TEXT PRIMARY KEY); CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, value TEXT, created_at INTEGER);'
        : 'CREATE TABLE session (id TEXT PRIMARY KEY); CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, value TEXT, active INTEGER, created_at INTEGER);'
    )
    if (opts?.withSession) {
      db.prepare('INSERT INTO session (id) VALUES (?)').run('s1')
    }
    const stmt = db.prepare(
      opts?.legacyNoActive
        ? 'INSERT INTO credential (id, integration_id, value, created_at) VALUES (?, ?, ?, ?)'
        : 'INSERT INTO credential (id, integration_id, value, active, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    rows.forEach(([intId, val, active, created], i) =>
      opts?.legacyNoActive
        ? stmt.run(`r${i}`, intId, val, created)
        : stmt.run(`r${i}`, intId, val, active, created)
    )
  } finally {
    db.close()
  }
}

describe('PR 5 data pending records, local capture, and OpenCode filtered keys', () => {
  it('projects active pure key/api + inactive metadata-only, skips extra-config/OAuth/wellknown/inactive, handles legacy schema without active, and rejects conversation DBs and symlinks', async () => {
    const srcRoot = makeRoot()
    const svc = new ManagedDataAccountService(srcRoot)
    const dbPath = join(srcRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db')
    seedOpenCodeDb(dbPath, [
      ['openai', JSON.stringify({ type: 'key', key: 'active-key-1' }), 1, 200],
      ['openai', JSON.stringify({ type: 'key', key: 'inactive-key-canary' }), 0, 100],
      ['anthropic', JSON.stringify({ type: 'api', key: 'legacy-api-key' }), 1, 200],
      [
        'extraCfg',
        JSON.stringify({ type: 'key', key: 'extra-cfg-canary', headers: { a: '1' } }),
        1,
        200
      ],
      [
        'github',
        JSON.stringify({ type: 'oauth', access: 'oauth-canary', refresh: 'r', expires: 1 }),
        1,
        200
      ],
      ['custom', JSON.stringify({ type: 'wellknown', key: 'wk', token: 'wk-canary' }), 1, 200]
    ])
    // Inactive profile has a symlinked DB; must never be opened, projected as metadata-only.
    mkdirSync(join(srcRoot, 'opencode', ID_2, 'data', 'opencode'), { recursive: true, mode: 0o700 })
    symlinkSync(
      '/nonexistent/canary',
      join(srcRoot, 'opencode', ID_2, 'data', 'opencode', 'opencode.db')
    )
    await svc.runRosterOp(async ({ persist }) =>
      persist('opencode', {
        accounts: [
          {
            id: ID_1,
            label: 'Work OC',
            integrations: ['openai', 'anthropic', 'github'],
            createdAt: 100
          },
          { id: ID_2, label: 'Inactive OC', integrations: ['openai'], createdAt: 200 }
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
        missingIntegrations: ['extraCfg', 'github', 'custom']
      },
      { id: ID_2, label: 'Inactive OC', paused: false, keys: [] }
    ])
    expect(JSON.stringify(projected)).not.toMatch(
      /inactive-key-canary|extra-cfg-canary|oauth-canary|wk-canary/
    )

    // Legacy schema without `active`: newer OAuth supersedes older key for the same integration.
    const legRoot = makeRoot()
    const legSvc = new ManagedDataAccountService(legRoot)
    seedOpenCodeDb(
      join(legRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db'),
      [
        ['openai', JSON.stringify({ type: 'key', key: 'old-key-canary' }), 1, 100],
        [
          'openai',
          JSON.stringify({ type: 'oauth', access: 'new-oauth', refresh: 'r', expires: 1 }),
          1,
          200
        ]
      ],
      { legacyNoActive: true }
    )
    await legSvc.runRosterOp(async ({ persist }) =>
      persist('opencode', {
        accounts: [{ id: ID_1, label: 'Legacy', integrations: ['openai'], createdAt: 100 }],
        activeAccountId: ID_1
      })
    )
    const legProj = await projectOpenCodeFilteredKeysV1({ service: legSvc })
    expect(legProj?.accounts[0].keys).toEqual([])
    expect(legProj?.accounts[0].missingIntegrations).toEqual(['openai'])
    expect(JSON.stringify(legProj)).not.toContain('old-key-canary')

    // Symlinked SQLite sidecar (`opencode.db-wal`) is rejected.
    symlinkSync('/nonexistent/wal', `${dbPath}-wal`)
    await expect(projectOpenCodeFilteredKeysV1({ service: svc })).rejects.toThrow(/sidecar/)
    rmSync(`${dbPath}-wal`)

    // Conversation DB is rejected.
    const convRoot = makeRoot()
    const convSvc = new ManagedDataAccountService(convRoot)
    seedOpenCodeDb(
      join(convRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db'),
      [['openai', JSON.stringify({ type: 'key', key: 'k' }), 1, 100]],
      { withSession: true }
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

  it('imports filtered keys via isolated offline stdin importer with hardened DB permissions, reports partial installs, guards pending launch/select, and fills in place on retry or local capture', async () => {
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
      { service: svc, now: () => 5000, runImporter: async () => ({ ok: false, unavailable: true }) }
    )
    expect(missing.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: true,
      reason: 'importerUnavailable',
      missingIntegrations: ['github', 'openai']
    })
    expect(svc.list('opencode').activeAccountId).toBeNull()
    expect(svc.launchEnvironment('opencode')).toEqual({})
    await expect(svc.select('opencode', ID_1)).rejects.toThrow(/needs sign-in/i)
    expect(() => svc.environmentForAccount('opencode', ID_1)).toThrow(/needs sign-in/i)
    await svc.markSignedOut('opencode', ID_1, undefined)
    expect(svc.list('opencode').accounts[0].signedOutAt).toBe(5000)

    // 2. Same-ID retry installs subset (`openai` only), hardens DB permissions, and reports uninstalled `anthropic` in missingIntegrations.
    const partialImporter: OpenCodeOfflineImporter = async ({ dataHome, stdinJson, env }) => {
      capturedStdin.push(stdinJson)
      capturedEnv.push(env)
      const entries = JSON.parse(stdinJson) as {
        integration_id: string
        type: string
        key: string
      }[]
      seedOpenCodeDb(join(dataHome, 'opencode', 'opencode.db'), [
        [
          entries[0].integration_id,
          JSON.stringify({ type: entries[0].type, key: entries[0].key }),
          1,
          100
        ]
      ])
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
      { service: svc, runImporter: partialImporter }
    )
    expect(retry.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: false,
      targetAccountId: ID_1,
      missingIntegrations: ['anthropic']
    })
    expect(JSON.parse(capturedStdin[0])).toEqual([
      { integration_id: 'openai', type: 'key', key: 'active-key-1' },
      { integration_id: 'anthropic', type: 'key', key: 'legacy-api-key' }
    ])
    expect(capturedEnv[0].OPENCODE_AUTH_CONTENT).toBe('')
    expect(capturedEnv[0].HOME).toBe(join(dstRoot, 'opencode', ID_1))
    if (process.platform !== 'win32') {
      const dbMode = lstatSync(
        join(dstRoot, 'opencode', ID_1, 'data', 'opencode', 'opencode.db')
      ).mode
      expect(dbMode & 0o077).toBe(0)
    }
    expect(svc.list('opencode').accounts[0].integrations).toEqual(['openai'])
    await svc.select('opencode', ID_1)
    expect(svc.list('opencode').activeAccountId).toBe(ID_1)

    // 3. OAuth-only profile lands pending preserving existing activeAccountId; interrupted local capture leaves pending, valid capture completes it.
    await importOpenCodeProfilesV1(
      { accounts: [{ id: ID_2, label: 'OAuth OC', paused: false, keys: [] }], selectedIndex: 0 },
      { service: svc, now: () => 6000 }
    )
    expect(svc.list('opencode').activeAccountId).toBe(ID_1)
    await expect(captureIntoPendingDataProfile(svc, 'opencode', ID_2, makeRoot())).rejects.toThrow()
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

  it('supports Devin pending profile creation and same-ID fill, and enforces 64-profile capacity limit', async () => {
    const dstRoot = makeRoot()
    const svc = new ManagedDataAccountService(dstRoot)

    // Create pending Devin profile (no key) -> guarded from select, then filled in place by same UUID.
    const pend = await importDevinStaticProfilesV1(
      { accounts: [{ id: ID_1, label: 'Pending Devin', paused: false }], selectedIndex: 0 },
      { service: svc, now: () => 5000 }
    )
    expect(pend.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: true,
      targetAccountId: ID_1
    })
    expect(svc.list('devin').activeAccountId).toBeNull()
    await expect(svc.select('devin', ID_1)).rejects.toThrow(/needs sign-in/i)

    const filled = await importDevinStaticProfilesV1(
      {
        accounts: [
          { id: ID_1, label: 'Pending Devin', paused: false, windsurfApiKey: 'filled-key' }
        ]
      },
      { service: svc }
    )
    expect(filled.outcomes[0]).toMatchObject({
      status: 'added',
      needsSignIn: false,
      targetAccountId: ID_1
    })
    await svc.select('devin', ID_1)
    expect(svc.list('devin').activeAccountId).toBe(ID_1)

    // 64-profile capacity limit on OpenCode.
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
      { accounts: [{ id: ID_2, label: 'Over Cap', paused: false, keys: [] }] },
      { service: svc }
    )
    expect(res.outcomes[0]).toMatchObject({ status: 'skipped', reason: 'capacityReached' })
  })
})
