import {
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
      if (info.isDirectory()) {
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
    'bridges config/skills/hooks/history on POSIX with zero external ~/.gemini/antigravity-cli mutation',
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
        join(profileDir, 'config', 'hooks.json'),
        join(profileDir, 'config', 'skills'),
        join(appDataDir, 'conversations'),
        join(appDataDir, 'brain')
      ]) {
        expect((await lstat(p)).isSymbolicLink()).toBe(true)
      }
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

  it('uses bounded changed-only copies on Windows and omits excluded files', async () => {
    const root = await makeTemp()
    const [userData, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const extGemini = join(userHome, '.gemini')
    await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), 'hello')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'secret.sqlite'), 'nope')
    await writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    const { profileDir } = await prepareAntigravityProfile({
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
    await expect(lstat(join(extGemini, 'antigravity-cli'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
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
