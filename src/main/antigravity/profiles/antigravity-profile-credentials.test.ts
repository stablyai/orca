import { lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { credential } from '../native-account-test-fixtures'
import {
  completeManagedProfileUnifiedFlag,
  seedManagedProfileCredential
} from './antigravity-profile-credentials'
import { AntigravityProfilePathError } from './antigravity-profile-paths'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-profile-credentials-'))
  dirs.push(dir)
  return dir
}
const unifiedCred = (sub: string) =>
  JSON.stringify({ ...JSON.parse(credential(sub)), unified: true })

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-credentials', () => {
  it('serializes credential transitions, requires a real unified token on flag recovery, and refuses symlink attacks', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const first = await seedManagedProfileCredential({
      userDataDir: userData,
      accountId: 'acct-swap',
      credentials: unifiedCred('u1'),
      userHome
    })
    expect(first.slot).toBe('unified')
    if (process.platform !== 'win32') {
      expect((await stat(first.tokenPath)).mode & 0o777).toBe(0o600)
    }
    const flagPath = join(first.appDataDir, 'antigravity-oauth-token-unified-session')
    const legacyPath = join(first.appDataDir, 'antigravity-oauth-token')
    const unifiedPath = join(first.appDataDir, 'antigravity-oauth-token-unified')
    expect((await lstat(flagPath)).isFile()).toBe(true)

    const second = await seedManagedProfileCredential({
      userDataDir: userData,
      accountId: 'acct-swap',
      credentials: credential('l1'),
      userHome
    })
    expect(second.slot).toBe('legacy')
    for (const stale of [unifiedPath, flagPath]) {
      await expect(lstat(stale)).rejects.toMatchObject({ code: 'ENOENT' })
    }

    // Recovery on a legacy-only profile (or empty/wrong-slot unified token) must fail without deleting legacy or publishing flag.
    await expect(
      completeManagedProfileUnifiedFlag({ userDataDir: userData, accountId: 'acct-swap', userHome })
    ).rejects.toThrow()
    expect(await readFile(legacyPath, 'utf8')).toBe(credential('l1'))
    await expect(lstat(flagPath)).rejects.toMatchObject({ code: 'ENOENT' })

    await writeFile(unifiedPath, '', 'utf8')
    await expect(
      completeManagedProfileUnifiedFlag({ userDataDir: userData, accountId: 'acct-swap', userHome })
    ).rejects.toThrow()
    expect(await readFile(legacyPath, 'utf8')).toBe(credential('l1'))
    await expect(lstat(flagPath)).rejects.toMatchObject({ code: 'ENOENT' })

    await writeFile(unifiedPath, credential('not-unified'), 'utf8')
    await expect(
      completeManagedProfileUnifiedFlag({ userDataDir: userData, accountId: 'acct-swap', userHome })
    ).rejects.toThrow()
    expect(await readFile(legacyPath, 'utf8')).toBe(credential('l1'))
    await expect(lstat(flagPath)).rejects.toMatchObject({ code: 'ENOENT' })

    // With a valid unified token present, recovery publishes the flag and retires legacy.
    await writeFile(unifiedPath, unifiedCred('u-recovered'), 'utf8')
    await completeManagedProfileUnifiedFlag({
      userDataDir: userData,
      accountId: 'acct-swap',
      userHome
    })
    expect((await lstat(flagPath)).isFile()).toBe(true)
    expect(await readFile(unifiedPath, 'utf8')).toBe(unifiedCred('u-recovered'))
    await expect(lstat(legacyPath)).rejects.toMatchObject({ code: 'ENOENT' })

    // Concurrent opposite-slot transitions serialize per profile and always leave one complete valid login.
    await Promise.all([
      seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: unifiedCred('u-race-1'),
        userHome
      }),
      seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: credential('l-race-1'),
        userHome
      }),
      seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: unifiedCred('u-race-2'),
        userHome
      }),
      seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: credential('l-race-2'),
        userHome
      })
    ])
    const hasFlag = await lstat(flagPath).then(
      () => true,
      () => false
    )
    if (hasFlag) {
      expect(await readFile(unifiedPath, 'utf8')).toBe(unifiedCred('u-race-2'))
      await expect(lstat(legacyPath)).rejects.toMatchObject({ code: 'ENOENT' })
    } else {
      expect(await readFile(legacyPath, 'utf8')).toBe(credential('l-race-2'))
      await expect(lstat(unifiedPath)).rejects.toMatchObject({ code: 'ENOENT' })
    }

    if (process.platform !== 'win32') {
      const victim = join(root, 'victim-token')
      await writeFile(victim, 'do-not-overwrite')
      await rm(legacyPath, { force: true })
      await symlink(victim, legacyPath)
      await expect(
        seedManagedProfileCredential({
          userDataDir: userData,
          accountId: 'acct-swap',
          credentials: credential('l2'),
          userHome
        })
      ).rejects.toThrow(AntigravityProfilePathError)
      expect(await readFile(victim, 'utf8')).toBe('do-not-overwrite')
    }
  })
})
