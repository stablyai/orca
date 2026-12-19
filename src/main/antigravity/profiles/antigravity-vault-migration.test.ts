import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { StoredAntigravityAccount } from '../native-account-store'
import { credential } from '../native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../native-credential-codec'
import { antigravityProfileAppDataDir, antigravityProfileDir } from './antigravity-profile-paths'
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
})
