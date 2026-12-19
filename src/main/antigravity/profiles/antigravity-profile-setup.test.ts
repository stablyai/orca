import { createHash } from 'node:crypto'
import * as fsPromises from 'node:fs/promises'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
import { credential } from '../native-account-test-fixtures'
import * as bridge from './antigravity-profile-bridge'
import {
  applyScannedMirrorDir,
  loadBridgeManifest,
  saveBridgeManifest,
  scanMirrorDirBounded
} from './antigravity-profile-mirror'
import { AntigravityProfilePathError } from './antigravity-profile-paths'
import {
  isExcludedAntigravityProfileName,
  prepareAntigravityProfile,
  scanExternalAntigravityBridgeSources,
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
const expectAbsent = (p: string) => expect(lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })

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
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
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
      await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), '# skill')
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
        userDataDir,
        accountId: 'acct-1',
        userHome,
        platform: 'linux'
      })
      await seedManagedProfileCredential({
        userDataDir,
        accountId: 'acct-1',
        credentials: unifiedCred('managed-1'),
        userHome
      })

      expect(warnings).toEqual([])
      expect((await lstat(join(profileDir, 'config', 'skills'))).isSymbolicLink()).toBe(false)
      for (const p of [
        join(profileDir, 'GEMINI.md'),
        join(profileDir, 'config', 'skills', 'demo', 'SKILL.md'),
        join(appDataDir, 'conversations'),
        join(appDataDir, 'brain')
      ]) {
        expect((await lstat(p)).isSymbolicLink()).toBe(true)
      }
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
        await expectAbsent(join(appDataDir, absent))
      }
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves nonempty private history, rejects credential/outside aliases on POSIX & Windows, and never creates external installation_id',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      await mkdir(extApp, { recursive: true })
      await writeFile(join(extApp, 'antigravity-oauth-token'), credential('secret'), {
        mode: 0o600
      })

      const first = await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-hist',
        userHome,
        platform: 'linux'
      })
      await expectAbsent(join(extApp, 'installation_id'))
      await mkdir(join(first.appDataDir, 'conversations'), { recursive: true })
      await writeFile(join(first.appDataDir, 'conversations', 'private-chat.json'), '{"priv":1}')

      await mkdir(join(extApp, 'conversations'), { recursive: true })
      await writeFile(join(extApp, 'conversations', 'ext-chat.json'), '{"ext":1}')
      const outside = join(root, 'outside-dir')
      await mkdir(outside, { recursive: true })
      await symlink(outside, join(extApp, 'brain'))
      await symlink(join(extApp, 'antigravity-oauth-token'), join(extGemini, 'GEMINI.md'))
      const beforeExt = await snapshotTree(extGemini)

      const second = await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-hist',
        userHome,
        platform: 'linux'
      })
      expect(second.warnings.length).toBeGreaterThanOrEqual(2)
      expect((await lstat(join(first.appDataDir, 'conversations'))).isSymbolicLink()).toBe(false)
      expect(
        await readFile(join(first.appDataDir, 'conversations', 'private-chat.json'), 'utf8')
      ).toBe('{"priv":1}')
      await expectAbsent(join(extApp, 'conversations', 'private-chat.json'))
      await expectAbsent(join(first.profileDir, 'GEMINI.md'))
      await expectAbsent(join(first.appDataDir, 'brain'))
      await expectAbsent(join(extApp, 'installation_id'))
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)

      const winRes = await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-win-alias',
        userHome,
        platform: 'win32'
      })
      await expectAbsent(join(winRes.profileDir, 'GEMINI.md'))
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)
    }
  )

  it('uses bounded changed-only copies on Windows, preserves private files on errors/absence/exhaustion, and stops on cycles', async () => {
    const root = await makeTemp()
    const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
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
      userDataDir,
      accountId: 'win-1',
      userHome,
      platform: 'win32'
    })
    const copiedSkill = join(profileDir, 'config', 'skills', 'demo', 'SKILL.md')
    expect((await lstat(copiedSkill)).isSymbolicLink()).toBe(false)
    expect(await readFile(copiedSkill, 'utf8')).toBe('hello')
    expect(await readFile(join(profileDir, 'config', 'hooks.json'), 'utf8')).toBe('{"v":1}')
    await expectAbsent(join(profileDir, 'config', 'skills', 'demo', 'secret.sqlite'))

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
        userDataDir,
        accountId: 'win-1',
        userHome,
        platform: 'win32'
      })
      await expectAbsent(copiedSkill)
      expect(await readFile(privateSkill, 'utf8')).toBe('private-skill-data')
      expect(await readFile(join(profileDir, 'AGENTS.md'), 'utf8')).toBe('# agents')
      expect(await readFile(join(appDataDir, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    } finally {
      if (process.platform !== 'win32') {
        await chmod(join(extApp, 'settings.json'), 0o600)
      }
    }

    await mkdir(join(extGemini, 'config', 'skills', 's1'), { recursive: true })
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'a.md'), 'a')
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'b.md'), 'b')
    await prepareAntigravityProfile({
      userDataDir,
      accountId: 'win-budget',
      userHome,
      platform: 'win32'
    })
    const budgetProfile = join(userDataDir, 'antigravity-profiles', 'win-budget')
    await writeFile(join(extGemini, 'config', 'skills', 's1', 'c.md'), 'c')
    const exhaustedRun = await prepareAntigravityProfile({
      userDataDir,
      accountId: 'win-budget',
      userHome,
      platform: 'win32',
      mirrorLimits: { maxFiles: 1 }
    })
    expect(exhaustedRun.mirrorBudget.exhausted).toBe(true)
    expect(await readFile(join(budgetProfile, 'config', 'skills', 's1', 'a.md'), 'utf8')).toBe('a')
    expect(await readFile(join(budgetProfile, 'config', 'skills', 's1', 'b.md'), 'utf8')).toBe('b')

    if (process.platform !== 'win32') {
      const cycleDir = join(extGemini, 'skills')
      await mkdir(cycleDir, { recursive: true })
      await writeFile(join(cycleDir, 'ok.md'), 'ok')
      await symlink(cycleDir, join(cycleDir, 'loop1'))
      await symlink(cycleDir, join(cycleDir, 'loop2'))
      const cycleRes = await prepareAntigravityProfile({
        userDataDir,
        accountId: 'win-cycle',
        userHome,
        platform: 'win32'
      })
      expect(cycleRes.mirrorBudget.visitedDirs).toBeLessThanOrEqual(4)
      expect(await readFile(join(cycleRes.profileDir, 'skills', 'ok.md'), 'utf8')).toBe('ok')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'revalidates history and config links, verifies reuse destinations, and blocks unsafe POSIX descendants',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      const [outsideDir, unrelatedDir] = [join(root, 'outside'), join(root, 'unrelated')]
      await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
      await mkdir(join(extApp, 'brain'), { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await mkdir(unrelatedDir, { recursive: true })
      await writeFile(join(outsideDir, 'keep.txt'), 'untouched')
      await writeFile(join(unrelatedDir, 'keep.txt'), 'unrelated')
      await writeFile(join(extApp, 'antigravity-oauth-token'), credential('secret'), {
        mode: 0o600
      })
      await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), 'good-skill')
      await writeFile(join(extGemini, 'config', 'skills', 'demo', 'secret.sqlite'), 'nope')
      await symlink(
        join(extApp, 'antigravity-oauth-token'),
        join(extGemini, 'config', 'skills', 'demo', 'token')
      )
      await symlink(
        join(outsideDir, 'keep.txt'),
        join(extGemini, 'config', 'skills', 'demo', 'escape')
      )

      const first = await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-reval',
        userHome,
        platform: 'linux'
      })
      expect(
        await readFile(join(first.profileDir, 'config', 'skills', 'demo', 'SKILL.md'), 'utf8')
      ).toBe('good-skill')
      for (const blocked of ['token', 'escape', 'secret.sqlite']) {
        await expectAbsent(join(first.profileDir, 'config', 'skills', 'demo', blocked))
      }
      expect(first.warnings.length).toBeGreaterThanOrEqual(2)

      const brainLink = join(first.appDataDir, 'brain')
      await rm(brainLink)
      await symlink(unrelatedDir, brainLink, 'dir')
      await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-reval',
        userHome,
        platform: 'linux'
      })
      expect(await realpath(brainLink)).toBe(await realpath(join(extApp, 'brain')))
      expect(await readFile(join(unrelatedDir, 'keep.txt'), 'utf8')).toBe('unrelated')

      await rm(join(extApp, 'brain'), { recursive: true, force: true })
      await symlink(outsideDir, join(extApp, 'brain'), 'dir')
      await rm(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'))
      await symlink(
        join(extApp, 'antigravity-oauth-token'),
        join(extGemini, 'config', 'skills', 'demo', 'SKILL.md')
      )
      await symlink(outsideDir, join(first.profileDir, 'skills'), 'dir')
      await symlink(outsideDir, join(extGemini, 'skills'), 'dir')

      await prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-reval',
        userHome,
        platform: 'linux'
      })
      await expectAbsent(brainLink)
      await expectAbsent(join(first.profileDir, 'config', 'skills', 'demo', 'SKILL.md'))
      await expectAbsent(join(first.profileDir, 'skills'))
      expect(await readFile(join(outsideDir, 'keep.txt'), 'utf8')).toBe('untouched')
      expect(await readFile(join(extApp, 'antigravity-oauth-token'), 'utf8')).toBe(
        credential('secret')
      )
    }
  )

  it('preserves unowned/identical/edited private files, rejects traversal manifest keys, and guards symlinked manifests', async () => {
    const root = await makeTemp()
    const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const extGemini = join(userHome, '.gemini')
    const extApp = join(extGemini, 'antigravity-cli')
    await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
    await mkdir(extApp, { recursive: true })
    await writeFile(join(extGemini, 'AGENTS.md'), '# external-agents')
    await writeFile(join(extApp, 'settings.json'), '{"ext":true}')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'collide.md'), 'ext-collide')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'same.md'), 'identical-bytes')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'managed.md'), 'managed-v1')

    if (process.platform !== 'win32') {
      const pDir = join(userDataDir, 'antigravity-profiles', 'priv-posix')
      await mkdir(join(pDir, 'antigravity-cli'), { recursive: true })
      await writeFile(join(pDir, 'AGENTS.md'), '# private-agents')
      await writeFile(join(pDir, 'antigravity-cli', 'settings.json'), '{"private":true}')
      await prepareAntigravityProfile({
        userDataDir,
        accountId: 'priv-posix',
        userHome,
        platform: 'linux'
      })
      expect((await lstat(join(pDir, 'AGENTS.md'))).isSymbolicLink()).toBe(false)
      expect(await readFile(join(pDir, 'AGENTS.md'), 'utf8')).toBe('# private-agents')
      expect(await readFile(join(pDir, 'antigravity-cli', 'settings.json'), 'utf8')).toBe(
        '{"private":true}'
      )
    }

    const wDir = join(userDataDir, 'antigravity-profiles', 'priv-win')
    await mkdir(join(wDir, 'config', 'skills', 'demo'), { recursive: true })
    await writeFile(join(wDir, 'config', 'skills', 'demo', 'collide.md'), 'private-diff')
    await writeFile(join(wDir, 'config', 'skills', 'demo', 'same.md'), 'identical-bytes')
    await prepareAntigravityProfile({
      userDataDir,
      accountId: 'priv-win',
      userHome,
      platform: 'win32'
    })
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'collide.md'), 'utf8')).toBe(
      'private-diff'
    )
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'same.md'), 'utf8')).toBe(
      'identical-bytes'
    )
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'managed.md'), 'utf8')).toBe(
      'managed-v1'
    )

    await writeFile(join(wDir, 'config', 'skills', 'demo', 'managed.md'), 'user-edited')
    await writeFile(join(extGemini, 'config', 'skills', 'demo', 'managed.md'), 'managed-v2')
    await prepareAntigravityProfile({
      userDataDir,
      accountId: 'priv-win',
      userHome,
      platform: 'win32'
    })
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'managed.md'), 'utf8')).toBe(
      'user-edited'
    )
    await rm(join(extGemini, 'config', 'skills'), { recursive: true, force: true })
    await prepareAntigravityProfile({
      userDataDir,
      accountId: 'priv-win',
      userHome,
      platform: 'win32'
    })
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'same.md'), 'utf8')).toBe(
      'identical-bytes'
    )
    expect(await readFile(join(wDir, 'config', 'skills', 'demo', 'managed.md'), 'utf8')).toBe(
      'user-edited'
    )

    const seeded = await seedManagedProfileCredential({
      userDataDir,
      accountId: 'priv-win',
      credentials: unifiedCred('u-manifest'),
      userHome
    })
    const markerPath = join(seeded.appDataDir, 'antigravity-oauth-token-unified-session')
    const emptyHash = createHash('sha256').update(Buffer.alloc(0)).digest('hex')
    const forgedKey = 'skills/../antigravity-cli/antigravity-oauth-token-unified-session'
    await writeFile(
      join(wDir, bridge.BRIDGE_MANIFEST_FILE),
      JSON.stringify({ [forgedKey]: emptyHash })
    )
    await prepareAntigravityProfile({
      userDataDir,
      accountId: 'priv-win',
      userHome,
      platform: 'win32'
    })
    expect((await lstat(markerPath)).isFile()).toBe(true)

    const inMemoryForged: Record<string, string> = { [forgedKey]: emptyHash }
    await applyScannedMirrorDir(
      wDir,
      'skills',
      {
        status: 'absent',
        files: [],
        skipped: new Set(),
        rejected: new Set(),
        complete: true,
        warnings: []
      },
      inMemoryForged
    )
    expect((await lstat(markerPath)).isFile()).toBe(true)

    if (process.platform !== 'win32') {
      const decoy = join(root, 'decoy-manifest.json')
      await writeFile(decoy, `{"config/hooks.json":"${emptyHash}"}`)
      await rm(join(wDir, bridge.BRIDGE_MANIFEST_FILE), { force: true })
      await symlink(decoy, join(wDir, bridge.BRIDGE_MANIFEST_FILE))
      expect(await loadBridgeManifest(wDir)).toEqual({})
      await expect(saveBridgeManifest(wDir, { 'config/hooks.json': emptyHash })).rejects.toThrow(
        AntigravityProfilePathError
      )
      expect(await readFile(decoy, 'utf8')).toContain(emptyHash)
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'preserves prior links and copies on ~/.gemini root EACCES and prunes only on definitive ENOENT',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      await mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
      await mkdir(join(extApp, 'brain'), { recursive: true })
      await writeFile(join(extGemini, 'GEMINI.md'), '# keep')
      await writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')
      await writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), 'keep-skill')

      const prep = (
        accountId: string,
        platform: 'linux' | 'win32',
        externalBridge?: Awaited<ReturnType<typeof scanExternalAntigravityBridgeSources>>
      ) => prepareAntigravityProfile({ userDataDir, accountId, userHome, platform, externalBridge })
      const posix = await prep('err-posix', 'linux')
      const win = await prep('err-win', 'win32')

      await chmod(userHome, 0o000)
      let pRootErr: Awaited<ReturnType<typeof scanExternalAntigravityBridgeSources>>
      let wRootErr: Awaited<ReturnType<typeof scanExternalAntigravityBridgeSources>>
      try {
        pRootErr = await scanExternalAntigravityBridgeSources(userHome, 'linux')
        wRootErr = await scanExternalAntigravityBridgeSources(userHome, 'win32')
        expect(pRootErr.warnings.length).toBeGreaterThan(0)
        expect(wRootErr.warnings.length).toBeGreaterThan(0)
        expect(pRootErr.links.get('GEMINI.md')?.status).toBe('error')
        expect(wRootErr.mirrors.get('config/skills')?.status).toBe('error')
        await expect(prep('err-posix', 'linux')).rejects.toThrow(AntigravityProfilePathError)
      } finally {
        await chmod(userHome, 0o700)
      }
      expect((await prep('err-posix', 'linux', pRootErr)).warnings.length).toBeGreaterThan(0)
      expect((await prep('err-win', 'win32', wRootErr)).warnings.length).toBeGreaterThan(0)

      await chmod(extGemini, 0o000)
      try {
        expect((await prep('err-posix', 'linux')).warnings.length).toBeGreaterThan(0)
        expect((await prep('err-win', 'win32')).warnings.length).toBeGreaterThan(0)
        expect((await lstat(join(posix.profileDir, 'GEMINI.md'))).isSymbolicLink()).toBe(true)
        expect((await lstat(join(posix.appDataDir, 'brain'))).isSymbolicLink()).toBe(true)
        expect(await readFile(join(posix.profileDir, 'config', 'hooks.json'), 'utf8')).toBe(
          '{"v":1}'
        )
        expect(
          await readFile(join(win.profileDir, 'config', 'skills', 'demo', 'SKILL.md'), 'utf8')
        ).toBe('keep-skill')
      } finally {
        await chmod(extGemini, 0o700)
      }

      await rm(extGemini, { recursive: true, force: true })
      await prep('err-posix', 'linux')
      await prep('err-win', 'win32')
      await expectAbsent(join(posix.profileDir, 'GEMINI.md'))
      await expectAbsent(join(posix.profileDir, 'config', 'hooks.json'))
      await expectAbsent(join(win.profileDir, 'config', 'skills', 'demo', 'SKILL.md'))
    }
  )

  it('streams entries via opendir without readdir, bounds actual read bytes on growth, and checks history emptiness without readdir', async () => {
    const root = await makeTemp()
    const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
    const extGemini = join(userHome, '.gemini')
    const skillsDir = join(extGemini, 'skills')
    await mkdir(skillsDir, { recursive: true })
    for (let i = 0; i < 40; i += 1) {
      await writeFile(join(skillsDir, `f-${String(i).padStart(2, '0')}.md`), 'abc')
    }

    const readdirSpy = vi.spyOn(fsPromises, 'readdir')
    try {
      const budget = { files: 0, bytes: 0, visitedDirs: 0, visitedEntries: 0, exhausted: false }
      const scanned = await scanMirrorDirBounded(
        {
          geminiRoot: { status: 'ok', realPath: await realpath(extGemini) },
          budget,
          platform: 'win32',
          limits: { maxEntries: 5 }
        },
        'skills',
        skillsDir,
        'copy'
      )
      expect(readdirSpy).not.toHaveBeenCalled()
      expect(budget.exhausted).toBe(true)
      expect(budget.visitedEntries).toBeLessThanOrEqual(5)
      expect(scanned.complete).toBe(false)

      const growDir = join(extGemini, 'config', 'rules')
      await mkdir(growDir, { recursive: true })
      await writeFile(join(growDir, 'grown.md'), 'x'.repeat(50))
      const realGemini = await realpath(extGemini)
      const origValidate = bridge.validateExternalSource
      const validateSpy = vi
        .spyOn(bridge, 'validateExternalSource')
        .mockImplementation(async (gRoot, src, kind) => {
          const res = await origValidate(gRoot, src, kind)
          return res.status === 'ok' && res.kind === 'file' && src.endsWith('grown.md')
            ? { ...res, info: { ...res.info, size: 2 } as typeof res.info }
            : res
        })
      try {
        const byteBudget = {
          files: 0,
          bytes: 0,
          visitedDirs: 0,
          visitedEntries: 0,
          exhausted: false
        }
        const byteScan = await scanMirrorDirBounded(
          {
            geminiRoot: { status: 'ok', realPath: realGemini },
            budget: byteBudget,
            platform: 'win32',
            limits: { maxBytes: 10 }
          },
          'config/rules',
          growDir,
          'copy'
        )
        expect(byteBudget.exhausted).toBe(true)
        expect(byteBudget.bytes).toBeLessThanOrEqual(10)
        expect(byteScan.files).toEqual([])
      } finally {
        validateSpy.mockRestore()
      }

      await mkdir(join(extGemini, 'antigravity-cli', 'brain'), { recursive: true })
      await mkdir(join(extGemini, 'antigravity-cli', 'conversations'), { recursive: true })
      const pDir = join(userDataDir, 'antigravity-profiles', 'hist-empty')
      await mkdir(join(pDir, 'antigravity-cli', 'brain'), { recursive: true })
      await mkdir(join(pDir, 'antigravity-cli', 'conversations'), { recursive: true })
      await writeFile(join(pDir, 'antigravity-cli', 'conversations', 'keep.json'), '{}')
      readdirSpy.mockClear()
      await prepareAntigravityProfile({
        userDataDir,
        accountId: 'hist-empty',
        userHome,
        platform: process.platform === 'win32' ? 'win32' : 'linux'
      })
      expect(readdirSpy).not.toHaveBeenCalled()
      expect((await lstat(join(pDir, 'antigravity-cli', 'brain'))).isSymbolicLink()).toBe(true)
      expect((await lstat(join(pDir, 'antigravity-cli', 'conversations'))).isSymbolicLink()).toBe(
        false
      )
    } finally {
      readdirSpy.mockRestore()
    }
  })
})
