import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import { credential } from '../native-account-test-fixtures'
import { AntigravityProfilePathError } from './antigravity-profile-paths'
import {
  isExcludedAntigravityProfileName,
  prepareAntigravityProfile,
  seedManagedProfileCredential
} from './antigravity-profile-setup'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-profile-setup-'))
  dirs.push(dir)
  return dir
}
const unifiedCred = (sub: string) =>
  JSON.stringify({ ...JSON.parse(credential(sub)), unified: true })

async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (cur: string, rel: string) => {
    for (const name of (await readdir(cur).catch(() => [])).sort()) {
      const [full, key] = [join(cur, name), rel ? `${rel}/${name}` : name]
      const info = await lstat(full)
      if (info.isSymbolicLink()) {
        out[key] = 'symlink'
      } else if (info.isDirectory()) {
        out[key] = 'dir'
        await walk(full, key)
      } else {
        out[key] = `file:${info.size}:${await readFile(full, 'utf8')}`
      }
    }
  }
  await walk(dir, '')
  return out
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-setup', () => {
  it('excludes credentials, cache, server state, locks, and sqlite files', () => {
    for (const name of [
      'antigravity-oauth-token',
      'antigravity-oauth-token-unified',
      'antigravity-oauth-token-unified-session',
      'antigravity-unified-session',
      'cache',
      '.cli-server.json',
      'state.lock',
      'history.sqlite-wal',
      'store.db'
    ]) {
      expect(isExcludedAntigravityProfileName(name)).toBe(true)
    }
    expect(isExcludedAntigravityProfileName('hooks.json')).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'bridges config/skills/hooks/history on POSIX with read-only hooks copy and zero external writes',
    async () => {
      const root = await makeTemp()
      const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      for (const rel of [
        'config/skills/demo',
        'config/rules',
        'skills/s1',
        'antigravity-cli/skills/a1',
        'antigravity-cli/conversations',
        'antigravity-cli/brain',
        'antigravity-cli/cache'
      ]) {
        await mkdir(join(extGemini, ...rel.split('/')), { recursive: true })
      }
      await writeFile(join(extGemini, 'GEMINI.md'), '# rules')
      await writeFile(join(extGemini, 'AGENTS.md'), '# agents')
      await writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[]}')
      await writeFile(join(extApp, 'settings.json'), '{"theme":"dark"}')
      await writeFile(join(extApp, 'installation_id'), 'inst-123')
      await writeFile(join(extApp, 'antigravity-oauth-token'), credential('external'), {
        mode: 0o600
      })
      await writeFile(join(extApp, '.cli-server.json'), '{"port":1}')
      await writeFile(join(extApp, 'conversations', 'c1.json'), '{}')

      const beforeExt = await snapshotTree(extGemini)
      const { profileDir, appDataDir, warnings } = await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'acct-1',
        userHome,
        platform: 'linux'
      })
      await seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-1',
        credentials: unifiedCred('managed-1'),
        userHome
      })

      expect(warnings).toEqual([])
      for (const p of [
        join(profileDir, 'GEMINI.md'),
        join(profileDir, 'config', 'skills'),
        join(appDataDir, 'conversations'),
        join(appDataDir, 'brain')
      ]) {
        expect((await lstat(p)).isSymbolicLink()).toBe(true)
      }
      // hooks.json must be a read-only regular copy, never a writable symlink.
      const hooksStat = await lstat(join(profileDir, 'config', 'hooks.json'))
      expect(hooksStat.isSymbolicLink()).toBe(false)
      expect(hooksStat.isFile()).toBe(true)
      expect(hooksStat.mode & 0o222).toBe(0)
      expect(await readFile(join(profileDir, 'config', 'hooks.json'), 'utf8')).toBe('{"hooks":[]}')

      expect(await readFile(join(appDataDir, 'installation_id'), 'utf8')).toBe('inst-123')
      expect(await readFile(join(appDataDir, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
        unifiedCred('managed-1')
      )
      for (const absent of ['antigravity-oauth-token', '.cli-server.json', 'cache']) {
        await expect(lstat(join(appDataDir, absent))).rejects.toMatchObject({ code: 'ENOENT' })
      }
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves nonempty private history, rejects credential/outside aliases on POSIX & Windows, and never creates external installation_id',
    async () => {
      const root = await makeTemp()
      const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      await mkdir(extApp, { recursive: true })
      await writeFile(join(extApp, 'antigravity-oauth-token'), credential('secret'), {
        mode: 0o600
      })
      // 1) Initial setup without external conversations or installation_id.
      const first = await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'acct-hist',
        userHome,
        platform: 'linux'
      })
      await expect(lstat(join(extApp, 'installation_id'))).rejects.toMatchObject({ code: 'ENOENT' })

      // Private conversation created inside managed profile.
      await mkdir(join(first.appDataDir, 'conversations'), { recursive: true })
      await writeFile(join(first.appDataDir, 'conversations', 'private-chat.json'), '{"priv":1}')

      // Now external conversations appears, plus external GEMINI.md symlinked to oauth token,
      // and external brain symlinked outside ~/.gemini.
      await mkdir(join(extApp, 'conversations'), { recursive: true })
      await writeFile(join(extApp, 'conversations', 'ext-chat.json'), '{"ext":1}')
      const outside = join(root, 'outside-dir')
      await mkdir(outside, { recursive: true })
      await symlink(outside, join(extApp, 'brain'))
      await symlink(join(extApp, 'antigravity-oauth-token'), join(extGemini, 'GEMINI.md'))
      const beforeExt = await snapshotTree(extGemini)

      // 2) Repeated POSIX setup: must preserve private history without writing externally,
      // reject GEMINI.md -> oauth token alias, reject brain -> outside alias, and not create installation_id.
      const second = await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'acct-hist',
        userHome,
        platform: 'linux'
      })
      expect(second.warnings.length).toBeGreaterThanOrEqual(2)
      expect((await lstat(join(first.appDataDir, 'conversations'))).isSymbolicLink()).toBe(false)
      expect(
        await readFile(join(first.appDataDir, 'conversations', 'private-chat.json'), 'utf8')
      ).toBe('{"priv":1}')
      await expect(lstat(join(extApp, 'conversations', 'private-chat.json'))).rejects.toMatchObject(
        { code: 'ENOENT' }
      )
      await expect(lstat(join(first.profileDir, 'GEMINI.md'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await expect(lstat(join(first.appDataDir, 'brain'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await expect(lstat(join(extApp, 'installation_id'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)

      // 3) Simulated Windows setup must also reject GEMINI.md -> oauth token alias.
      const winRes = await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'acct-win-alias',
        userHome,
        platform: 'win32'
      })
      await expect(lstat(join(winRes.profileDir, 'GEMINI.md'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)
    }
  )

  it('uses bounded changed-only copies on Windows, preserves private files on errors/absence/exhaustion, and stops on cycles', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const extGemini = join(userHome, '.gemini')
    const extApp = join(extGemini, 'antigravity-cli')
    await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
    await mkdir(extApp, { recursive: true })
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), 'hello')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'secret.sqlite'), 'nope')
    await writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')
    await writeFile(join(extApp, 'settings.json'), '{"theme":"dark"}')
    await writeFile(join(extGemini, 'AGENTS.md'), '# agents')

    const { profileDir, appDataDir } = await prepareAntigravityProfile({
      userDataDir: userData,
      accountId: 'win-1',
      userHome,
      platform: 'win32'
    })
    const copiedSkill = join(profileDir, 'config', 'skills', 'demo', 'SKILL.md')
    expect((await lstat(copiedSkill)).isSymbolicLink()).toBe(false)
    expect(await readFile(copiedSkill, 'utf8')).toBe('hello')
    expect(await readFile(join(profileDir, 'config', 'hooks.json'), 'utf8')).toBe('{"v":1}')
    await expect(
      lstat(join(profileDir, 'config', 'skills', 'demo', 'secret.sqlite'))
    ).rejects.toMatchObject({ code: 'ENOENT' })

    // Create private skill inside profile, remove external skills, make AGENTS.md oversize, and make settings.json unreadable.
    const privateSkill = join(profileDir, 'config', 'skills', 'private-only', 'SKILL.md')
    await mkdir(join(profileDir, 'config', 'skills', 'private-only'), { recursive: true })
    await writeFile(privateSkill, 'private-skill-data')
    await rm(join(extGemini, 'config', 'skills'), { recursive: true, force: true })
    await writeFile(join(extGemini, 'AGENTS.md'), 'a'.repeat(ANTIGRAVITY_SETTINGS_MAX_BYTES + 10))
    if (process.platform !== 'win32') {
      await chmod(join(extApp, 'settings.json'), 0o000)
    }

    try {
      await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'win-1',
        userHome,
        platform: 'win32'
      })
      // Unmodified owned copy removed on confirmed absence, while private skill, oversize AGENTS.md, and unreadable settings.json survive.
      await expect(lstat(copiedSkill)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(privateSkill, 'utf8')).toBe('private-skill-data')
      expect(await readFile(join(profileDir, 'AGENTS.md'), 'utf8')).toBe('# agents')
      expect(await readFile(join(appDataDir, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    } finally {
      if (process.platform !== 'win32') {
        await chmod(join(extApp, 'settings.json'), 0o600)
      }
    }

    // Budget exhaustion preserves untouched destination files.
    await mkdir(join(extGemini, 'config', 'skills', 's1'), { recursive: true })
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'a.md'), 'a')
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'b.md'), 'b')
    await prepareAntigravityProfile({
      userDataDir: userData,
      accountId: 'win-budget',
      userHome,
      platform: 'win32'
    })
    const budgetProfile = join(userData, 'antigravity-profiles', 'win-budget')
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'c.md'), 'c')
    const exhaustedRun = await prepareAntigravityProfile({
      userDataDir: userData,
      accountId: 'win-budget',
      userHome,
      platform: 'win32',
      mirrorLimits: { maxFiles: 1 }
    })
    expect(exhaustedRun.mirrorBudget.exhausted).toBe(true)
    expect(await readFile(join(budgetProfile, 'config', 'skills', 's1', 'a.md'), 'utf8')).toBe('a')
    expect(await readFile(join(budgetProfile, 'config', 'skills', 's1', 'b.md'), 'utf8')).toBe('b')

    // Cycle protection: two self-referencing directory links terminate with strictly bounded visits.
    if (process.platform !== 'win32') {
      const cycleDir = join(extGemini, 'skills')
      await mkdir(cycleDir, { recursive: true })
      await writeFile(join(cycleDir, 'ok.md'), 'ok')
      await symlink(cycleDir, join(cycleDir, 'loop1'))
      await symlink(cycleDir, join(cycleDir, 'loop2'))
      const cycleRes = await prepareAntigravityProfile({
        userDataDir: userData,
        accountId: 'win-cycle',
        userHome,
        platform: 'win32'
      })
      expect(cycleRes.mirrorBudget.visitedDirs).toBeLessThanOrEqual(4)
      expect(await readFile(join(cycleRes.profileDir, 'skills', 'ok.md'), 'utf8')).toBe('ok')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'seeds credential slots atomically, clears stale siblings, and refuses symlink attacks',
    async () => {
      const root = await makeTemp()
      const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const first = await seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: unifiedCred('u1'),
        userHome
      })
      expect(first.slot).toBe('unified')
      expect((await stat(first.tokenPath)).mode & 0o777).toBe(0o600)
      expect(
        (await lstat(join(first.appDataDir, 'antigravity-oauth-token-unified-session'))).isFile()
      ).toBe(true)

      const second = await seedManagedProfileCredential({
        userDataDir: userData,
        accountId: 'acct-swap',
        credentials: credential('l1'),
        userHome
      })
      expect(second.slot).toBe('legacy')
      for (const stale of [
        'antigravity-oauth-token-unified',
        'antigravity-oauth-token-unified-session'
      ]) {
        await expect(lstat(join(second.appDataDir, stale))).rejects.toMatchObject({
          code: 'ENOENT'
        })
      }
      const victim = join(root, 'victim-token')
      await writeFile(victim, 'do-not-overwrite')
      await rm(second.tokenPath)
      await symlink(victim, second.tokenPath)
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
  )
})
