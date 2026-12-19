import { existsSync, writeFileSync } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StoredAntigravityAccount } from '../native-account-store'
import { credential, refreshedWithoutIdToken } from '../native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { seedManagedProfileCredential } from './antigravity-profile-credentials'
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
const unifiedCred = (sub: string, gen = 1, email?: string) =>
  JSON.stringify({ ...JSON.parse(credential(sub, gen, email)), unified: true })
const appDirOf = (userData: string, id: string) =>
  antigravityProfileAppDataDir(antigravityProfileDir(userData, id))
const LEGACY = 'antigravity-oauth-token'
const UNIFIED = 'antigravity-oauth-token-unified'
const FLAG = 'antigravity-oauth-token-unified-session'
const readTok = (dir: string, file: string) => readFile(join(dir, file), 'utf8')
const hasFile = async (dir: string, file: string) => (await lstat(join(dir, file))).isFile()

function account(
  id: string,
  sub: string,
  unified = false,
  gen = 1,
  email?: string
): StoredAntigravityAccount {
  const raw = unified ? unifiedCred(sub, gen, email) : credential(sub, gen, email)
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
  it('plans covered overlap, flags ambiguous email matches, and rejects case-insensitive duplicate IDs', () => {
    const [live, leg, uni] = [
      account('acct-live', 'sub-live', true),
      account('acct-legacy', 'sub-legacy', false),
      account('acct-unified', 'sub-unified', true)
    ]
    const plan = planAntigravityVaultMigration({
      vault: { accounts: [live, leg, uni], selectedAccountId: 'acct-live' },
      systemDefaultLogin: parseAntigravityNativeCredential(live.credentials)
    })
    expect(plan).toMatchObject({
      coveredBySystemDefaultIds: ['acct-live'],
      ambiguousExternalMatchIds: [],
      toSeedIds: ['acct-legacy', 'acct-unified']
    })

    // Subjectless external login matching 2 distinct subjects by email stays explicit, never covered.
    const ambigPlan = planAntigravityVaultMigration({
      vault: {
        accounts: [
          account('acct-a', 'sub-a', false, 1, 'shared@example.com'),
          account('acct-b', 'sub-b', false, 2, 'shared@example.com')
        ],
        selectedAccountId: null
      },
      systemDefaultLogin: parseAntigravityNativeCredential(
        refreshedWithoutIdToken(3, 'refresh-external-other', 'shared@example.com')
      )
    })
    expect(ambigPlan).toMatchObject({
      coveredBySystemDefaultIds: [],
      toSeedIds: [],
      ambiguousExternalMatchIds: ['acct-a', 'acct-b']
    })

    const dupPlan = planAntigravityVaultMigration({
      vault: {
        accounts: [
          account('Acct-Dup', 'sub-1'),
          account('acct-dup', 'sub-2'),
          { ...account('acct-bad', 'sub-bad'), credentials: '{bad' }
        ],
        selectedAccountId: null
      },
      systemDefaultLogin: null
    })
    expect(dupPlan.toSeedIds).toEqual([])
    expect(dupPlan.entries).toEqual([
      { kind: 'skipped-invalid', accountId: 'Acct-Dup', reason: 'duplicate-account-id' },
      { kind: 'skipped-invalid', accountId: 'acct-dup', reason: 'duplicate-account-id' },
      { kind: 'skipped-invalid', accountId: 'acct-bad', reason: 'invalid-credential' }
    ])
  })

  it('seeds non-overlapping accounts, preserves live overlap precedence on retry, and stays idempotent', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const [acctA, acctB, acctC] = [
      account('acct-a', 'sub-a', false),
      account('acct-b', 'sub-b', true),
      account('acct-c', 'sub-c', true)
    ]
    const vault = { accounts: [acctA, acctB, acctC], selectedAccountId: 'acct-b' }
    const vaultSnapshot = JSON.stringify(vault)

    const first = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault,
      systemDefaultLogin: parseAntigravityNativeCredential(acctB.credentials)
    })
    expect(first).toMatchObject({
      failed: [],
      coveredBySystemDefaultIds: ['acct-b'],
      seededIds: ['acct-a', 'acct-c']
    })
    await expect(lstat(antigravityProfileDir(userData, 'acct-b'))).rejects.toMatchObject({
      code: 'ENOENT'
    })

    // Refresh acct-a on disk, then switch live external login to acct-a and rerun.
    const aApp = appDirOf(userData, 'acct-a')
    const refreshedA = credential('sub-a-refreshed')
    await writeFile(join(aApp, 'antigravity-oauth-token'), refreshedA, { mode: 0o600 })
    const second = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault,
      systemDefaultLogin: parseAntigravityNativeCredential(acctA.credentials)
    })
    expect(second).toMatchObject({
      coveredBySystemDefaultIds: ['acct-a'],
      alreadySeededIds: ['acct-c'],
      seededIds: ['acct-b']
    })
    expect(await readFile(join(aApp, 'antigravity-oauth-token'), 'utf8')).toBe(refreshedA)
    expect(JSON.stringify(vault)).toBe(vaultSnapshot)
  })

  it('preserves unreadable, corrupt, and ambiguous profiles without overwriting them, and recovers valid interrupted seeds', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const [interrupted, emptySeed, corrupt, ambiguous, unreadable, symlinked] = [
      account('acct-int', 'sub-int', true),
      account('acct-empty', 'sub-empty', false),
      account('acct-corrupt', 'sub-corrupt', false),
      account('acct-both', 'sub-both', true),
      account('acct-mode', 'sub-mode', true),
      account('acct-sym', 'sub-sym', false)
    ]

    const [intApp, emptyApp, corruptApp, bothApp, modeApp] = [
      interrupted,
      emptySeed,
      corrupt,
      ambiguous,
      unreadable
    ].map((a) => appDirOf(userData, a.id))
    await Promise.all(
      [intApp, emptyApp, corruptApp, bothApp, modeApp].map((d) =>
        mkdir(d, { recursive: true, mode: 0o700 })
      )
    )

    const refreshedUnified = unifiedCred('sub-int-refreshed')
    await writeFile(join(intApp, UNIFIED), refreshedUnified, { mode: 0o600 })
    await writeFile(join(emptyApp, LEGACY), '', { mode: 0o600 })
    await writeFile(join(corruptApp, LEGACY), '{', { mode: 0o600 })
    await writeFile(join(bothApp, LEGACY), credential('both-l'), { mode: 0o600 })
    await writeFile(join(bothApp, UNIFIED), unifiedCred('both-u'), { mode: 0o600 })
    const newerModeTok = unifiedCred('sub-mode-refreshed')
    await writeFile(join(modeApp, UNIFIED), newerModeTok, { mode: 0o644 })
    if (process.platform !== 'win32') {
      await chmod(join(modeApp, UNIFIED), 0o644)
      const outside = join(root, 'outside-profile')
      await mkdir(join(outside, 'antigravity-cli'), { recursive: true })
      await writeFile(join(outside, 'antigravity-cli', LEGACY), credential('out'), { mode: 0o600 })
      await symlink(outside, antigravityProfileDir(userData, symlinked.id))
    }

    const accounts =
      process.platform === 'win32'
        ? [interrupted, emptySeed, corrupt, ambiguous]
        : [interrupted, emptySeed, corrupt, ambiguous, unreadable, symlinked]
    const res = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: { accounts, selectedAccountId: null },
      systemDefaultLogin: null
    })

    expect(res).toMatchObject({ seededIds: ['acct-int', 'acct-empty'], alreadySeededIds: [] })
    expect(await readTok(intApp, UNIFIED)).toBe(refreshedUnified)
    expect(await hasFile(intApp, FLAG)).toBe(true)
    expect(await readTok(emptyApp, LEGACY)).toBe(emptySeed.credentials)
    expect(await readTok(corruptApp, LEGACY)).toBe('{')
    expect(await readTok(bothApp, LEGACY)).toBe(credential('both-l'))
    expect(res.failed.map((f) => f.accountId)).toEqual(
      expect.arrayContaining(
        process.platform === 'win32'
          ? ['acct-corrupt', 'acct-both']
          : ['acct-corrupt', 'acct-both', 'acct-mode', 'acct-sym']
      )
    )
    if (process.platform !== 'win32') {
      expect(await readTok(modeApp, UNIFIED)).toBe(newerModeTok)
    }
  })

  it('preserves concurrent logins published between inspection and seeding and surfaces bridge warnings', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const [freshRace, repairRace] = [
      account('acct-race-fresh', 'sub-old-fresh', false),
      account('acct-race-repair', 'sub-old-repair', false)
    ]
    const repairApp = appDirOf(userData, repairRace.id)
    await mkdir(repairApp, { recursive: true, mode: 0o700 })
    await writeFile(join(repairApp, LEGACY), credential('old-l'), { mode: 0o600 })
    await writeFile(join(repairApp, FLAG), '', { mode: 0o600 })

    const [freshWin, repairWin] = [
      unifiedCred('sub-concurrent-fresh'),
      unifiedCred('sub-concurrent-unified')
    ]
    const origPrepare = setupModule.prepareAntigravityProfile
    vi.spyOn(setupModule, 'prepareAntigravityProfile').mockImplementation(async (args) => {
      const prepared = await origPrepare(args)
      await seedManagedProfileCredential({
        userDataDir: userData,
        accountId: args.accountId,
        credentials: args.accountId === freshRace.id ? freshWin : repairWin,
        userHome
      })
      return { ...prepared, warnings: [...prepared.warnings, 'bridge-warning-sample'] }
    })

    const res = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: { accounts: [freshRace, repairRace], selectedAccountId: null },
      systemDefaultLogin: null
    })
    expect(res).toMatchObject({
      failed: [],
      seededIds: [],
      alreadySeededIds: [freshRace.id, repairRace.id],
      warnings: ['bridge-warning-sample']
    })
    expect(await readTok(appDirOf(userData, freshRace.id), UNIFIED)).toBe(freshWin)
    expect(await readTok(repairApp, UNIFIED)).toBe(repairWin)
    expect(await hasFile(repairApp, FLAG)).toBe(true)
  })

  it('does not delete absent sibling credentials created externally during migration seeding', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const acct = account('acct-ext-sib', 'sub-legacy-old', false)
    const appDir = appDirOf(userData, acct.id)
    const extUnified = unifiedCred('sub-external-new')
    let injected = false

    const res = await migrateAntigravityVaultToProfiles({
      userDataDir: userData,
      userHome,
      vault: { accounts: [acct], selectedAccountId: null },
      systemDefaultLogin: null,
      parseCredential: (raw) => {
        const parsed = parseAntigravityNativeCredential(raw)
        if (!injected && existsSync(join(appDir, LEGACY))) {
          injected = true
          writeFileSync(join(appDir, UNIFIED), extUnified, { mode: 0o600 })
          writeFileSync(join(appDir, FLAG), '', { mode: 0o600 })
        }
        return parsed
      }
    })
    expect(res.failed).toEqual([])
    expect(injected).toBe(true)
    expect(await readTok(appDir, UNIFIED)).toBe(extUnified)
    expect(await hasFile(appDir, FLAG)).toBe(true)
  })

  it('uses the supplied Windows host decoder consistently through planning, publication, and rerun verification', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const winU = JSON.stringify({ UNIFIED: true, unified: null, token: { access_token: 'win-u' } })
    const winL = JSON.stringify({ TOKEN: { access_token: 'win-l' } })
    const mkWin = (id: string, credentials: string): StoredAntigravityAccount => ({
      id,
      email: null,
      subject: null,
      authMethod: '',
      createdAt: 1000,
      updatedAt: 1000,
      credentials
    })
    const vault = {
      accounts: [mkWin('acct-win-u', winU), mkWin('acct-win-l', winL)],
      selectedAccountId: null
    }
    const opts = {
      userDataDir: userData,
      userHome,
      vault,
      systemDefaultLogin: null,
      parseCredential: parseAntigravityWindowsSnapshot
    }
    expect(await migrateAntigravityVaultToProfiles(opts)).toMatchObject({
      failed: [],
      seededIds: ['acct-win-u', 'acct-win-l']
    })
    const uApp = appDirOf(userData, 'acct-win-u')
    expect(await readTok(uApp, UNIFIED)).toBe(winU)
    expect(await hasFile(uApp, FLAG)).toBe(true)
    expect(await readTok(appDirOf(userData, 'acct-win-l'), LEGACY)).toBe(winL)
    expect(await migrateAntigravityVaultToProfiles(opts)).toMatchObject({
      failed: [],
      seededIds: [],
      alreadySeededIds: ['acct-win-u', 'acct-win-l']
    })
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
      const res = await migrateAntigravityVaultToProfiles({
        userDataDir: userData,
        userHome,
        vault: { accounts, selectedAccountId: null },
        systemDefaultLogin: null,
        parseCredential: (raw) => {
          parseOps += 1
          return parseAntigravityNativeCredential(raw)
        }
      })
      const scanCalls = scanSpy.mock.calls.length
      scanSpy.mockRestore()
      expect(res.failed).toEqual([])
      expect(res.seededIds).toHaveLength(count)
      expect(scanCalls).toBe(1)
      return { parseOps, scanCalls }
    }

    const [n10, n100] = [await runScale(10), await runScale(100)]
    // 1 planner parse + 1 seed-time verification parse per fresh account (2N), O(1) bridge scan.
    expect([n10.parseOps, n100.parseOps, n100.parseOps / n10.parseOps]).toEqual([20, 200, 10])
    expect([n10.scanCalls, n100.scanCalls]).toEqual([1, 1])
  })
})
