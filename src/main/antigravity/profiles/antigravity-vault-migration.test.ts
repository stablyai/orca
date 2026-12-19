import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StoredAntigravityAccount } from '../native-account-store'
import { credential } from '../native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import { antigravityProfileAppDataDir, antigravityProfileDir } from './antigravity-profile-paths'
import * as setupModule from './antigravity-profile-setup'
import {
  migrateAntigravityVaultToProfiles,
  planAntigravityVaultMigration
} from './antigravity-vault-migration'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-vault-mig-'))
  dirs.push(dir)
  return dir
}
const unifiedCred = (sub: string) =>
  JSON.stringify({ ...JSON.parse(credential(sub)), unified: true })

function account(id: string, sub: string, unified = false): StoredAntigravityAccount {
  const raw = unified ? unifiedCred(sub) : credential(sub)
  const parsed = parseAntigravityNativeCredential(raw)
  return {
    id,
    email: parsed.identity?.email ?? null,
    subject: parsed.identity?.subject ?? null,
    authMethod: parsed.authMethod,
    createdAt: 1000,
    updatedAt: 1000,
    credentials: raw
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('antigravity-vault-migration', () => {
  it('routes live-matching vault account via coveredBySystemDefault and plans seeding for inactive ones', () => {
    const live = account('acct-live', 'sub-live', true)
    const inactiveLegacy = account('acct-legacy', 'sub-legacy', false)
    const inactiveUnified = account('acct-unified', 'sub-unified', true)
    const plan = planAntigravityVaultMigration({
      vault: { accounts: [live, inactiveLegacy, inactiveUnified], selectedAccountId: 'acct-live' },
      systemDefaultLogin: parseAntigravityNativeCredential(live.credentials)
    })
    expect(plan.coveredBySystemDefaultIds).toEqual(['acct-live'])
    expect(plan.toSeedIds).toEqual(['acct-legacy', 'acct-unified'])
    expect(plan.entries).toEqual([
      { kind: 'covered-by-system-default', accountId: 'acct-live', strongMatch: true },
      { kind: 'seed', accountId: 'acct-legacy', slot: 'legacy' },
      { kind: 'seed', accountId: 'acct-unified', slot: 'unified' }
    ])
  })

  it('guards malformed subjectless credentials without crashing migration', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const live = account('acct-live', 'sub-live', true)
    const valid = account('acct-ok', 'sub-ok', false)
    const malformed: StoredAntigravityAccount = {
      id: 'acct-bad',
      email: null,
      subject: null,
      authMethod: 'google',
      createdAt: 1000,
      updatedAt: 1000,
      credentials: '{not-valid-json'
    }
    const result = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: { accounts: [malformed, live, valid], selectedAccountId: 'acct-live' },
      systemDefaultLogin: parseAntigravityNativeCredential(live.credentials)
    })
    expect(result.failed).toEqual([])
    expect(result.seededIds).toEqual(['acct-ok'])
    expect(result.coveredBySystemDefaultIds).toEqual(['acct-live'])
    expect(result.plan.entries).toContainEqual({
      kind: 'skipped-invalid',
      accountId: 'acct-bad',
      reason: 'invalid-credential'
    })
  })

  it('seeds non-overlapping accounts, never clones covered login, and stays idempotent across restarts', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const [live, otherLegacy, otherUnified] = [
      account('acct-live', 'sub-live', true),
      account('acct-legacy', 'sub-legacy', false),
      account('acct-unified', 'sub-unified', true)
    ]
    const vault = { accounts: [live, otherLegacy, otherUnified], selectedAccountId: 'acct-live' }
    const vaultSnapshot = JSON.stringify(vault)
    const systemDefaultLogin = parseAntigravityNativeCredential(live.credentials)

    const first = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault,
      systemDefaultLogin
    })
    expect(first.failed).toEqual([])
    expect(first.coveredBySystemDefaultIds).toEqual(['acct-live'])
    expect(first.seededIds).toEqual(['acct-legacy', 'acct-unified'])
    await expect(lstat(antigravityProfileDir(userData, 'acct-live'))).rejects.toMatchObject({
      code: 'ENOENT'
    })

    const legacyApp = antigravityProfileAppDataDir(antigravityProfileDir(userData, 'acct-legacy'))
    const unifiedApp = antigravityProfileAppDataDir(antigravityProfileDir(userData, 'acct-unified'))
    expect(await readFile(join(legacyApp, 'antigravity-oauth-token'), 'utf8')).toBe(
      otherLegacy.credentials
    )
    expect(await readFile(join(unifiedApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
      otherUnified.credentials
    )
    expect(
      (await lstat(join(unifiedApp, 'antigravity-oauth-token-unified-session'))).isFile()
    ).toBe(true)

    const refreshed = credential('sub-legacy-refreshed')
    await writeFile(join(legacyApp, 'antigravity-oauth-token'), refreshed, { mode: 0o600 })
    const second = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault,
      systemDefaultLogin
    })
    expect(second.seededIds).toEqual([])
    expect(second.alreadySeededIds).toEqual(['acct-legacy', 'acct-unified'])
    expect(second.coveredBySystemDefaultIds).toEqual(['acct-live'])
    expect(await readFile(join(legacyApp, 'antigravity-oauth-token'), 'utf8')).toBe(refreshed)
    expect(JSON.stringify(vault)).toBe(vaultSnapshot)
  })

  it('recovers interrupted unified seed without overwriting refreshed token, rejects empty files and symlinked parents', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const interrupted = account('acct-interrupted', 'sub-int', true)
    const emptySeed = account('acct-empty', 'sub-empty', false)
    const symlinked = account('acct-sym', 'sub-sym', false)

    // Interrupted unified seed: newer refreshed unified token exists on disk, but unified session flag was never written.
    const intApp = antigravityProfileAppDataDir(antigravityProfileDir(userData, interrupted.id))
    await mkdir(intApp, { recursive: true, mode: 0o700 })
    const refreshedUnified = unifiedCred('sub-int-refreshed')
    await writeFile(join(intApp, 'antigravity-oauth-token-unified'), refreshedUnified, {
      mode: 0o600
    })

    // Empty 0-byte legacy token file must NOT count as already seeded.
    const emptyApp = antigravityProfileAppDataDir(antigravityProfileDir(userData, emptySeed.id))
    await mkdir(emptyApp, { recursive: true, mode: 0o700 })
    await writeFile(join(emptyApp, 'antigravity-oauth-token'), '', { mode: 0o600 })

    // Symlinked profile parent must be rejected before trusting existing files.
    if (process.platform !== 'win32') {
      const outside = join(root, 'outside-profile')
      await mkdir(join(outside, 'antigravity-cli'), { recursive: true })
      await writeFile(
        join(outside, 'antigravity-cli', 'antigravity-oauth-token'),
        credential('outside'),
        { mode: 0o600 }
      )
      await symlink(outside, antigravityProfileDir(userData, symlinked.id))
    }

    const result = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: {
        accounts:
          process.platform === 'win32'
            ? [interrupted, emptySeed]
            : [interrupted, emptySeed, symlinked],
        selectedAccountId: null
      },
      systemDefaultLogin: null
    })

    expect(result.seededIds).toEqual(['acct-interrupted', 'acct-empty'])
    expect(result.alreadySeededIds).toEqual([])
    // Interrupted unified account kept its refreshed token AND gained its missing session flag.
    expect(await readFile(join(intApp, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
      refreshedUnified
    )
    expect((await lstat(join(intApp, 'antigravity-oauth-token-unified-session'))).isFile()).toBe(
      true
    )
    // Empty file was properly replaced with real credentials.
    expect(await readFile(join(emptyApp, 'antigravity-oauth-token'), 'utf8')).toBe(
      emptySeed.credentials
    )
    if (process.platform !== 'win32') {
      expect(result.failed).toHaveLength(1)
      expect(result.failed[0]!.accountId).toBe('acct-sym')
    }

    // Subsequent run treats both recovered accounts as already seeded.
    const rerun = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: { accounts: [interrupted, emptySeed], selectedAccountId: null },
      systemDefaultLogin: null
    })
    expect(rerun.seededIds).toEqual([])
    expect(rerun.alreadySeededIds).toEqual(['acct-interrupted', 'acct-empty'])
  })

  it('scales linearly O(N) across N=10 and 10N=100 accounts with one shared external bridge scan', async () => {
    const runScale = async (count: number) => {
      const root = await makeTemp()
      const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
      await writeFile(join(extGemini, 'GEMINI.md'), '# shared')
      await writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[]}')
      await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), 'demo')

      const accounts = Array.from({ length: count }, (_, i) =>
        account(`acct-${i}`, `sub-${i}`, i % 2 === 0)
      )
      let parseOps = 0
      const scanSpy = vi.spyOn(setupModule, 'scanExternalAntigravityBridgeSources')
      const trackedParse: typeof parseAntigravityNativeCredential = (raw) => {
        parseOps += 1
        return parseAntigravityNativeCredential(raw)
      }
      const res = await migrateAntigravityVaultToProfiles({
        userDataDir: userData,
        userHome,
        vault: { accounts, selectedAccountId: null },
        systemDefaultLogin: null,
        parseCredential: trackedParse
      })
      const scanCalls = scanSpy.mock.calls.length
      scanSpy.mockRestore()
      expect(res.failed).toEqual([])
      expect(res.seededIds).toHaveLength(count)
      expect(scanCalls).toBe(1)
      return { parseOps, scanCalls }
    }

    const n10 = await runScale(10)
    const n100 = await runScale(100)
    // Strictly linear: parseOps scales exactly 10x (not 100x quadratic) and external bridge scans stay O(1).
    expect(n10.parseOps).toBe(10)
    expect(n100.parseOps).toBe(100)
    expect(n100.parseOps / n10.parseOps).toBe(10)
    expect(n10.scanCalls).toBe(1)
    expect(n100.scanCalls).toBe(1)
  })
})
