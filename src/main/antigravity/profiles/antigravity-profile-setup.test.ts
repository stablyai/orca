import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { credential } from '../native-account-test-fixtures'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'
import * as guard from './antigravity-profile-setup-guard'
import {
  completeManagedProfileUnifiedFlag,
  isExcludedAntigravityProfileName,
  prepareAntigravityProfile,
  scanExternalAntigravityBridgeSources,
  seedManagedProfileCredential
} from './antigravity-profile-setup'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'agy-profile-setup-'))
  dirs.push(dir)
  return dir
}
const unifiedCred = (sub: string) =>
  JSON.stringify({ ...JSON.parse(credential(sub)), unified: true })
const expectAbsent = (p: string) => expect(fs.lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0
const makeErrno = (code: string, message = code) => Object.assign(new Error(message), { code })

async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (cur: string, rel: string) => {
    for (const name of (await fs.readdir(cur).catch(() => [])).sort()) {
      const [full, key] = [join(cur, name), rel ? `${rel}/${name}` : name]
      const info = await fs.lstat(full)
      if (info.isSymbolicLink()) {
        out[key] = 'symlink'
      } else if (info.isDirectory()) {
        out[key] = 'dir'
        await walk(full, key)
      } else {
        const mode = process.platform === 'win32' ? 0 : info.mode & 0o777
        out[key] = `file:${info.size}:${mode}:${info.nlink}:${await fs.readFile(full, 'utf8')}`
      }
    }
  }
  await walk(dir, '')
  return out
}

async function makeEnv() {
  const root = await makeTemp()
  const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
  const extGemini = join(userHome, '.gemini')
  const extApp = join(extGemini, 'antigravity-cli')
  const prep = (
    accountId: string,
    platform: NodeJS.Platform,
    extra?: Omit<
      Parameters<typeof prepareAntigravityProfile>[0],
      'userDataDir' | 'accountId' | 'userHome' | 'platform'
    >
  ) => prepareAntigravityProfile({ userDataDir, accountId, userHome, platform, ...extra })
  return { root, userDataDir, userHome, extGemini, extApp, prep }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-setup', () => {
  it('prepares Windows-mode copies with read-only hooks, private edit preservation, and credential re-exports', async () => {
    const { userDataDir, userHome, extGemini, extApp, prep } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config', 'skills', 'demo'), { recursive: true })
    await fs.mkdir(extApp, { recursive: true })
    await fs.writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), '# v1')
    await fs.writeFile(join(extGemini, 'GEMINI.md'), '# rules')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[1]}')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-win-1')
    await fs.writeFile(join(extApp, 'antigravity-oauth-token'), credential('external'))
    expect(isExcludedAntigravityProfileName('antigravity-oauth-token')).toBe(true)

    const beforeExt = await snapshotTree(extGemini)
    const first = await prep('acct-win', 'win32')
    expect(first.warnings).toEqual([])
    const hooksPath = join(first.profileDir, 'config', 'hooks.json')
    const skillPath = join(first.profileDir, 'config', 'skills', 'demo', 'SKILL.md')
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    expect(await fs.readFile(hooksPath, 'utf8')).toBe('{"hooks":[1]}')
    expect(await fs.readFile(skillPath, 'utf8')).toBe('# v1')
    expect(await fs.readFile(join(first.appDataDir, 'installation_id'), 'utf8')).toBe('inst-win-1')
    await expectAbsent(join(first.appDataDir, 'antigravity-oauth-token'))

    // Private edit to GEMINI.md is preserved while unmodified hooks & skill update on refresh
    const geminiDst = join(first.profileDir, 'GEMINI.md')
    await fs.writeFile(geminiDst, '# private edit')
    await fs.writeFile(join(extGemini, 'GEMINI.md'), '# upstream v2')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[2]}')
    await fs.writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), '# v2')
    const second = await prep('acct-win', 'win32')
    expect(second.warnings).toEqual([])
    expect(await fs.readFile(geminiDst, 'utf8')).toBe('# private edit')
    expect(await fs.readFile(hooksPath, 'utf8')).toBe('{"hooks":[2]}')
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    expect(await fs.readFile(skillPath, 'utf8')).toBe('# v2')

    // Re-exported credential helpers seed & repair unified marker inside managed profile only
    const seeded = await seedManagedProfileCredential({
      userDataDir,
      accountId: 'acct-win',
      credentials: unifiedCred('managed-win'),
      userHome
    })
    await fs.rm(join(seeded.appDataDir, 'antigravity-oauth-token-unified-session'))
    const repaired = await completeManagedProfileUnifiedFlag({
      userDataDir,
      accountId: 'acct-win',
      userHome
    })
    expect(repaired.slot).toBe('unified')
    expect(
      (
        await fs.lstat(join(repaired.appDataDir, 'antigravity-oauth-token-unified-session'))
      ).isFile()
    ).toBe(true)

    // Removing external hooks removes unmodified managed copy without touching external tree
    await fs.rm(join(extGemini, 'config', 'hooks.json'))
    const third = await prep('acct-win', 'win32')
    expect(third.warnings).toEqual([])
    await expectAbsent(hooksPath)
    expect(await fs.readFile(join(extApp, 'antigravity-oauth-token'), 'utf8')).toBe(
      beforeExt['antigravity-cli/antigravity-oauth-token'].split(':').slice(4).join(':')
    )
  })

  it.skipIf(process.platform === 'win32')(
    'bridges POSIX links, read-only hooks, history dirs, and reused external scans with refreshed credential exclusions',
    async () => {
      const { userHome, extGemini, extApp, prep } = await makeEnv()
      for (const rel of [
        'config/skills/demo',
        'config/rules',
        'skills/s1',
        'antigravity-cli/skills/a1',
        'antigravity-cli/conversations',
        'antigravity-cli/brain',
        'antigravity-cli/cache'
      ]) {
        await fs.mkdir(join(extGemini, ...rel.split('/')), { recursive: true })
      }
      await fs.writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), '# skill')
      await fs.writeFile(join(extGemini, 'GEMINI.md'), '# rules')
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[1]}')
      await fs.writeFile(join(extApp, 'settings.json'), '{"theme":"dark"}')
      await fs.writeFile(join(extApp, 'installation_id'), 'inst-123')
      await fs.writeFile(join(extApp, 'antigravity-oauth-token'), credential('external'), {
        mode: 0o600
      })
      await fs.writeFile(join(extApp, '.cli-server.json'), '{"port":1}')
      await fs.writeFile(join(extApp, 'conversations', 'c1.json'), '{}')
      await fs.writeFile(join(extApp, 'brain', 'b1.md'), '# brain')

      // Pre-seed non-empty conversations (preserved) and empty brain (replaced by history symlink)
      const firstPre = join(
        extGemini,
        '..',
        '..',
        'user-data',
        'antigravity-profiles',
        'acct-posix',
        'antigravity-cli'
      )
      await fs.mkdir(join(firstPre, 'conversations'), { recursive: true })
      await fs.mkdir(join(firstPre, 'brain'), { recursive: true })
      await fs.writeFile(join(firstPre, 'conversations', 'keep.json'), '{"local":true}')

      const beforeExt = await snapshotTree(extGemini)
      const scan = await scanExternalAntigravityBridgeSources(userHome, 'linux')
      const res = await prep('acct-posix', 'linux', { externalBridge: scan })
      expect(res.warnings).toEqual([])
      expect(
        (
          await fs.lstat(join(res.profileDir, 'config', 'skills', 'demo', 'SKILL.md'))
        ).isSymbolicLink()
      ).toBe(true)
      expect((await fs.lstat(join(res.profileDir, 'GEMINI.md'))).isSymbolicLink()).toBe(true)
      expect((await fs.lstat(join(res.appDataDir, 'settings.json'))).isSymbolicLink()).toBe(true)

      const hooksStat = await fs.lstat(join(res.profileDir, 'config', 'hooks.json'))
      expect(hooksStat.isFile() && !hooksStat.isSymbolicLink()).toBe(true)
      expect(hooksStat.mode & 0o777).toBe(0o400)
      const instStat = await fs.lstat(join(res.appDataDir, 'installation_id'))
      expect(instStat.isFile() && !instStat.isSymbolicLink()).toBe(true)
      expect(instStat.mode & 0o777).toBe(0o400)

      expect((await fs.lstat(join(res.appDataDir, 'conversations'))).isSymbolicLink()).toBe(false)
      expect(await fs.readFile(join(res.appDataDir, 'conversations', 'keep.json'), 'utf8')).toBe(
        '{"local":true}'
      )
      expect((await fs.lstat(join(res.appDataDir, 'brain'))).isSymbolicLink()).toBe(true)
      await expectAbsent(join(res.appDataDir, 'antigravity-oauth-token'))
      await expectAbsent(join(res.appDataDir, '.cli-server.json'))
      await expectAbsent(join(res.appDataDir, 'cache'))
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)

      // Hard-linking a newly created credential file to installation_id invalidates reused copy
      await fs.link(
        join(extApp, 'installation_id'),
        join(extApp, 'antigravity-oauth-token-unified')
      )
      const res2 = await prep('acct-reuse', 'linux', { externalBridge: scan })
      expect(res2.warnings.some((w) => w.includes('Excluded credential inode'))).toBe(true)
      await expectAbsent(join(res2.appDataDir, 'installation_id'))
      expect((await fs.lstat(join(res2.profileDir, 'config', 'hooks.json'))).isFile()).toBe(true)
    }
  )

  it('blocks new copy and link publication while manifest is unreadable and recovers full ownership afterward', async () => {
    const { extGemini, extApp, prep } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config'), { recursive: true })
    await fs.mkdir(extApp, { recursive: true })
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    const plat: NodeJS.Platform = process.platform === 'win32' ? 'win32' : 'linux'
    const first = await prep('acct-unreadable', plat)
    expect(first.warnings).toEqual([])
    const mfPath = join(first.profileDir, bridge.BRIDGE_MANIFEST_FILE)
    const originalManifest = await fs.readFile(mfPath, 'utf8')

    // Prepare new external items during manifest outage
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":2}')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-during-outage')
    await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(extGemini, 'skills', 'fresh.md'), '# fresh')
    await fs.writeFile(join(extGemini, 'GEMINI.md'), '# gemini')

    const useChmod = process.platform !== 'win32' && !isRoot()
    await (useChmod ? fs.chmod(mfPath, 0o000) : fs.writeFile(mfPath, '{corrupt'))
    try {
      const during = await prep('acct-unreadable', plat)
      expect(during.warnings.length).toBeGreaterThan(0)
      expect(await fs.readFile(join(first.profileDir, 'config', 'hooks.json'), 'utf8')).toBe(
        '{"v":1}'
      )
      await expectAbsent(join(first.appDataDir, 'installation_id'))
      await expectAbsent(join(first.profileDir, 'skills', 'fresh.md'))
      await expectAbsent(join(first.profileDir, 'GEMINI.md'))
    } finally {
      await (useChmod ? fs.chmod(mfPath, 0o600) : fs.writeFile(mfPath, originalManifest))
    }

    // Original manifest was preserved; recovery publishes items with full ownership
    expect(await fs.readFile(mfPath, 'utf8')).toBe(originalManifest)
    const recovered = await prep('acct-unreadable', plat)
    expect(recovered.warnings).toEqual([])
    expect(await fs.readFile(join(first.profileDir, 'config', 'hooks.json'), 'utf8')).toBe(
      '{"v":2}'
    )
    expect(await fs.readFile(join(first.appDataDir, 'installation_id'), 'utf8')).toBe(
      'inst-during-outage'
    )
    expect(await fs.readFile(join(first.profileDir, 'skills', 'fresh.md'), 'utf8')).toBe('# fresh')

    // Subsequent update to installation_id proves ownership was recorded and not stranded as private
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-after-recovery')
    const updated = await prep('acct-unreadable', plat)
    expect(updated.warnings).toEqual([])
    expect(await fs.readFile(join(first.appDataDir, 'installation_id'), 'utf8')).toBe(
      'inst-after-recovery'
    )
  })

  it('enforces pre-publish manifest capacity and rejects when saving updated manifest fails', async () => {
    const { userDataDir, extGemini, extApp, prep } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config'), { recursive: true })
    await fs.mkdir(extApp, { recursive: true })
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    // Save failure rolls back fresh copy so retrying with v2 tracks ownership cleanly
    const origWrite = paths.writeDurableFile
    vi.spyOn(paths, 'writeDurableFile').mockImplementation(async (target, data, mode) => {
      if (target.endsWith(bridge.BRIDGE_MANIFEST_FILE)) {
        throw makeErrno('ENOSPC', 'No space left on device')
      }
      return origWrite(target, data, mode)
    })
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    await expectAbsent(
      join(paths.antigravityProfileDir(userDataDir, 'acct-save-fail'), 'config', 'hooks.json')
    )
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":2}')
    const afterFreshRetry = await prep('acct-save-fail', 'win32')
    expect(afterFreshRetry.warnings).toEqual([])
    const saveHooks = join(afterFreshRetry.profileDir, 'config', 'hooks.json')
    expect(await fs.readFile(saveHooks, 'utf8')).toBe('{"v":2}')

    // Save failure during update v2 -> v3 restores v2 so retrying with v3 updates and deletion cleans up
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":3}')
    vi.spyOn(paths, 'writeDurableFile').mockImplementation(async (target, data, mode) => {
      if (target.endsWith(bridge.BRIDGE_MANIFEST_FILE)) {
        throw makeErrno('ENOSPC', 'No space left on device')
      }
      return origWrite(target, data, mode)
    })
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    expect(await fs.readFile(saveHooks, 'utf8')).toBe('{"v":2}')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":4}')
    const afterUpdateRetry = await prep('acct-save-fail', 'win32')
    expect(afterUpdateRetry.warnings).toEqual([])
    expect(await fs.readFile(saveHooks, 'utf8')).toBe('{"v":4}')
    await fs.rm(join(extGemini, 'config', 'hooks.json'))
    expect((await prep('acct-save-fail', 'win32')).warnings).toEqual([])
    await expectAbsent(saveHooks)
    // Concurrent private edit between copy write and manifest ENOSPC is preserved by conditional rollback
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":5}')
    vi.spyOn(paths, 'writeDurableFile').mockImplementation(async (target, data, mode) => {
      if (target.endsWith(bridge.BRIDGE_MANIFEST_FILE)) {
        await fs.chmod(saveHooks, 0o600)
        await fs.writeFile(saveHooks, '{"private":true}')
        throw makeErrno('ENOSPC', 'No space left on device')
      }
      return origWrite(target, data, mode)
    })
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    expect(await fs.readFile(saveHooks, 'utf8')).toBe('{"private":true}')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    // Near-full manifest with retained incomplete-walk keys blocks publishing over-cap entries
    const base = await prep('acct-cap', 'win32')
    await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(extGemini, 'skills', 'keep.md'), '# keep')
    const nearFull: mirror.BridgeManifest = {}
    const pad = 'k'.repeat(2000)
    for (let i = 0; i < 2011; i += 1) {
      nearFull[`skills/${pad}-${String(i).padStart(4, '0')}.md`] = 'a'.repeat(64)
    }
    const loaded = await mirror.loadBridgeManifest(base.profileDir)
    Object.assign(nearFull, loaded.manifest)
    const padLeft =
      mirror.BRIDGE_MANIFEST_MAX_BYTES - Buffer.byteLength(JSON.stringify(nearFull), 'utf8') - 120
    nearFull[`skills/${'p'.repeat(padLeft)}.md`] = 'a'.repeat(64)
    await mirror.saveBridgeManifest(base.profileDir, nearFull)

    await fs.writeFile(join(extApp, 'installation_id'), 'inst-over-cap')
    const capped = await prep('acct-cap', 'win32', { mirrorLimits: { maxEntries: 0 } })
    expect(capped.warnings.some((w) => w.includes('size limit'))).toBe(true)
    await expectAbsent(join(base.appDataDir, 'installation_id'))
  })

  it.skipIf(process.platform === 'win32' || isRoot())(
    'rejects cleanly on fatal copy-destination symlink detachment failure without leaving an external hooks link usable',
    async () => {
      const { userDataDir, extGemini, extApp, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.mkdir(extApp, { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":["safe"]}')
      await fs.writeFile(join(extApp, 'installation_id'), 'inst-sibling')

      const profileDir = paths.antigravityProfileDir(userDataDir, 'acct-detach')
      const configDir = join(profileDir, 'config')
      await fs.mkdir(configDir, { recursive: true })
      const hooksLink = join(configDir, 'hooks.json')
      await fs.symlink(join(extGemini, 'config', 'hooks.json'), hooksLink)
      await fs.chmod(configDir, 0o500)

      try {
        await expect(prep('acct-detach', 'linux')).rejects.toThrow(
          paths.AntigravityProfilePathError
        )
        expect((await fs.lstat(hooksLink)).isSymbolicLink()).toBe(true)
        // Sibling installation_id persisted its ownership in manifest despite fatal hooks error
        const afterFail = await mirror.loadBridgeManifest(profileDir)
        expect(afterFail.status).toBe('ok')
        expect(afterFail.manifest['antigravity-cli/installation_id']).toBeDefined()
      } finally {
        await fs.chmod(configDir, 0o700)
      }

      const recovered = await prep('acct-detach', 'linux')
      expect(recovered.warnings).toEqual([])
      const hooksStat = await fs.lstat(hooksLink)
      expect(hooksStat.isFile() && !hooksStat.isSymbolicLink()).toBe(true)
      expect(hooksStat.mode & 0o777).toBe(0o400)
      expect(await fs.readFile(hooksLink, 'utf8')).toBe('{"hooks":["safe"]}')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'serializes overlapping first-time calls before userDataDir exists across symlinked ancestors and case-folded keys',
    async () => {
      const { root, userHome, extGemini, extApp } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.mkdir(extApp, { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')
      const scanA = await scanExternalAntigravityBridgeSources(userHome, 'darwin')
      await fs.writeFile(join(extApp, 'installation_id'), 'inst-first-race')
      const scanB = await scanExternalAntigravityBridgeSources(userHome, 'darwin')

      const realParent = join(root, 'real-parent')
      const linkParent = join(root, 'link-parent')
      await fs.mkdir(realParent, { recursive: true })
      await fs.symlink(realParent, linkParent, 'dir')

      // userDataDir does NOT exist yet; call 1 creates it while call 2 arrives after creation
      const userDataViaLink = join(linkParent, 'missing-user-data')
      const userDataViaReal = join(realParent, 'missing-user-data')
      let active = 0
      let maxConcurrent = 0
      let releaseFirst: (() => void) | undefined
      let firstEntered: (() => void) | undefined
      const enteredPromise = new Promise<void>((r) => {
        firstEntered = r
      })
      const gatePromise = new Promise<void>((r) => {
        releaseFirst = r
      })
      const origLoad = mirror.loadBridgeManifest
      let calls = 0
      vi.spyOn(mirror, 'loadBridgeManifest').mockImplementation(async (dir) => {
        calls += 1
        active += 1
        maxConcurrent = Math.max(maxConcurrent, active)
        try {
          if (calls === 1) {
            firstEntered?.()
            await gatePromise
          }
          return await origLoad(dir)
        } finally {
          active -= 1
        }
      })

      const p1 = prepareAntigravityProfile({
        userDataDir: userDataViaLink,
        accountId: 'acct-first',
        userHome,
        platform: 'darwin',
        externalBridge: scanA
      })
      await enteredPromise
      // Deterministic barrier: wait until both p2 and p3 finish canonical queue-key resolution
      const origKey = guard.resolveProfileQueueKey
      let resolvedContenders = 0
      let bothQueued: (() => void) | undefined
      const queuedPromise = new Promise<void>((r) => {
        bothQueued = r
      })
      vi.spyOn(guard, 'resolveProfileQueueKey').mockImplementation(async (...args) => {
        const key = await origKey(...args)
        resolvedContenders += 1
        if (resolvedContenders === 2) {
          bothQueued?.()
        }
        return key
      })
      const p2 = prepareAntigravityProfile({
        userDataDir: userDataViaLink,
        accountId: 'acct-first',
        userHome,
        platform: 'darwin',
        externalBridge: scanB
      })
      const p3 = prepareAntigravityProfile({
        userDataDir: userDataViaReal,
        accountId: 'ACCT-FIRST',
        userHome,
        platform: 'darwin',
        externalBridge: scanB
      })
      await queuedPromise
      await Promise.resolve()
      expect(calls).toBe(1)
      releaseFirst?.()

      const [r1, r2, r3] = await Promise.all([p1, p2, p3])
      expect(calls).toBe(3)
      expect(maxConcurrent).toBe(1)
      expect(r1.warnings).toEqual([])
      expect(r2.warnings).toEqual([])
      expect(r3.warnings).toEqual([])
      const loaded = await origLoad(r2.profileDir)
      expect(loaded.status).toBe('ok')
      expect(loaded.manifest['config/hooks.json']).toBeDefined()
      expect(loaded.manifest['antigravity-cli/installation_id']).toBeDefined()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'fails closed during manifest lockout on unsafe copy or history symlinks without mutating permissions',
    async () => {
      const { root, userDataDir, extGemini, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')
      const profileDir = paths.antigravityProfileDir(userDataDir, 'acct-lockout-unsafe')
      await fs.mkdir(join(profileDir, 'config'), { recursive: true })
      await fs.chmod(profileDir, 0o755)
      await fs.writeFile(join(profileDir, bridge.BRIDGE_MANIFEST_FILE), '{corrupt')

      // Safe lockout profile leaves permissions untouched and skips creating antigravity-cli
      const safeRes = await prep('acct-lockout-unsafe', 'linux')
      expect(safeRes.warnings.length).toBeGreaterThan(0)
      expect((await fs.lstat(profileDir)).mode & 0o777).toBe(0o755)
      await expectAbsent(paths.antigravityProfileAppDataDir(profileDir))

      // Pre-existing hooks symlink fails closed without detaching it
      const hooksLink = join(profileDir, 'config', 'hooks.json')
      await fs.symlink(join(extGemini, 'config', 'hooks.json'), hooksLink)
      await expect(prep('acct-lockout-unsafe', 'linux')).rejects.toThrow(
        paths.AntigravityProfilePathError
      )
      expect((await fs.lstat(hooksLink)).isSymbolicLink()).toBe(true)

      // Escaping history symlink fails closed during manifest lockout
      await fs.rm(hooksLink)
      const outside = join(root, 'outside-brain')
      await fs.mkdir(outside, { recursive: true })
      const appDir = paths.antigravityProfileAppDataDir(profileDir)
      await fs.mkdir(appDir, { recursive: true })
      await fs.symlink(outside, join(appDir, 'brain'), 'dir')
      await expect(prep('acct-lockout-unsafe', 'linux')).rejects.toThrow(
        paths.AntigravityProfilePathError
      )
      expect((await fs.lstat(join(appDir, 'brain'))).isSymbolicLink()).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'filters reused Windows directory copies on refreshed exclusions and incomplete coverage without mutating scan',
    async () => {
      const { root, userHome, extGemini, extApp, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
      await fs.mkdir(extApp, { recursive: true })
      const demoSrc = join(extGemini, 'skills', 'demo.md')
      const keepSrc = join(extGemini, 'skills', 'keep.md')
      const instSrc = join(extApp, 'installation_id')
      await fs.writeFile(demoSrc, '# demo')
      await fs.writeFile(keepSrc, '# keep')
      await fs.writeFile(instSrc, 'inst-reuse')

      const scan = await scanExternalAntigravityBridgeSources(userHome, 'win32')
      const origCount = scan.mirrors.get('skills')?.files.length ?? 0
      expect(origCount).toBe(2)

      // Hard-linking demo.md to an oauth token excludes it on reuse without mutating shared scan
      await fs.link(demoSrc, join(extApp, 'antigravity-oauth-token-unified'))
      const res1 = await prep('acct-win-excl', 'win32', { externalBridge: scan })
      expect(res1.warnings.some((w) => w.includes('Excluded credential inode'))).toBe(true)
      await expectAbsent(join(res1.profileDir, 'skills', 'demo.md'))
      expect(await fs.readFile(join(res1.profileDir, 'skills', 'keep.md'), 'utf8')).toBe('# keep')
      expect(scan.mirrors.get('skills')?.files.length).toBe(origCount)

      // Incomplete .orca-credential-switch coverage rejects multiply-linked cached copies
      await fs.rm(join(extApp, 'antigravity-oauth-token-unified'))
      const stageTarget = join(root, 'stage-target')
      await fs.mkdir(stageTarget, { recursive: true })
      await fs.link(demoSrc, join(stageTarget, 'linked-demo'))
      await fs.link(instSrc, join(stageTarget, 'linked-inst'))
      await fs.symlink(stageTarget, join(extApp, '.orca-credential-switch'), 'dir')

      const res2 = await prep('acct-win-incomp', 'win32', { externalBridge: scan })
      expect(res2.warnings.some((w) => w.includes('Excluded credential inode'))).toBe(true)
      await expectAbsent(join(res2.profileDir, 'skills', 'demo.md'))
      await expectAbsent(join(res2.appDataDir, 'installation_id'))
      expect(await fs.readFile(join(res2.profileDir, 'skills', 'keep.md'), 'utf8')).toBe('# keep')
      expect(scan.mirrors.get('skills')?.files.length).toBe(origCount)
    }
  )

  it('rejects reused external bridge scans with mismatched userHome or platform', async () => {
    const { root, userDataDir, userHome, extGemini } = await makeEnv()
    await fs.mkdir(extGemini, { recursive: true })
    const scan = await scanExternalAntigravityBridgeSources(userHome, 'win32')
    await expect(
      prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-mismatch-home',
        userHome: join(root, 'other-home'),
        platform: 'win32',
        externalBridge: scan
      })
    ).rejects.toThrow(paths.AntigravityProfilePathError)
    await expect(
      prepareAntigravityProfile({
        userDataDir,
        accountId: 'acct-mismatch-plat',
        userHome,
        platform: 'linux',
        externalBridge: scan
      })
    ).rejects.toThrow(paths.AntigravityProfilePathError)
  })

  it.skipIf(process.platform === 'win32')(
    'fails closed on unlink EIO (rmdir ENOTDIR), rejected history detach EACCES, post-write chmod EPERM, and realpath EIO',
    async () => {
      const { root, userDataDir, userHome, extGemini, extApp, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.mkdir(join(extApp, 'brain'), { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

      // 1. One-shot EIO on unlink of managed installation_id symlink (rmdir returns ENOTDIR) must reject
      const instProfile = paths.antigravityProfileDir(userDataDir, 'acct-unlink-eio')
      const instApp = paths.antigravityProfileAppDataDir(instProfile)
      await fs.mkdir(instApp, { recursive: true })
      const instLink = join(instApp, 'installation_id')
      await fs.symlink(join(extApp, 'installation_id'), instLink)
      const origUnlink = fs.unlink
      vi.spyOn(fs, 'unlink').mockImplementationOnce(async (p) => {
        if (String(p) === instLink) {
          throw makeErrno('EIO', 'transient unlink io error')
        }
        return origUnlink(p)
      })
      await expect(prep('acct-unlink-eio', 'linux')).rejects.toThrow(
        paths.AntigravityProfilePathError
      )
      expect((await fs.lstat(instLink)).isSymbolicLink()).toBe(true)
      vi.restoreAllMocks()

      // 2. Rejected history link whose unlink & rmdir fail with EACCES must reject
      const histRes = await prep('acct-hist-eacces', 'linux')
      const brainLink = join(histRes.appDataDir, 'brain')
      expect((await fs.lstat(brainLink)).isSymbolicLink()).toBe(true)
      const outside = join(root, 'escaped-brain')
      await fs.mkdir(outside, { recursive: true })
      await fs.rm(join(extApp, 'brain'), { recursive: true, force: true })
      await fs.symlink(outside, join(extApp, 'brain'), 'dir')
      const origRmdir = fs.rmdir
      vi.spyOn(fs, 'unlink').mockImplementation(async (p) => {
        if (String(p) === brainLink) {
          throw makeErrno('EACCES', 'cannot unlink history link')
        }
        return origUnlink(p)
      })
      vi.spyOn(fs, 'rmdir').mockImplementation(async (p, ...rest) => {
        if (String(p) === brainLink) {
          throw makeErrno('EACCES', 'cannot rmdir history link')
        }
        return origRmdir(p, ...rest)
      })
      await expect(prep('acct-hist-eacces', 'linux')).rejects.toThrow(
        paths.AntigravityProfilePathError
      )
      expect((await fs.lstat(brainLink)).isSymbolicLink()).toBe(true)
      vi.restoreAllMocks()
      await fs.rm(join(extApp, 'brain'))

      // 3. Post-write chmod EPERM on new Windows hooks copy rejects, persists ownership, and recovers on retry
      const origChmod = fs.chmod
      const chmodTarget = join(
        paths.antigravityProfileDir(userDataDir, 'acct-chmod-eperm'),
        'config',
        'hooks.json'
      )
      vi.spyOn(fs, 'chmod').mockImplementation(async (p, mode) => {
        if (String(p) === chmodTarget && (Number(mode) & 0o222) === 0) {
          throw makeErrno('EPERM', 'read-only chmod failed')
        }
        return origChmod(p, mode)
      })
      await expect(prep('acct-chmod-eperm', 'win32')).rejects.toThrow('read-only chmod failed')
      vi.restoreAllMocks()
      const recovered = await prep('acct-chmod-eperm', 'win32')
      expect(recovered.warnings).toEqual([])
      expect((await fs.lstat(chmodTarget)).mode & 0o222).toBe(0)

      // 4. One-shot EIO on realpath through symlinked parent fails closed instead of splitting queue
      const realParent = join(root, 'eio-real')
      const linkParent = join(root, 'eio-link')
      await fs.mkdir(realParent, { recursive: true })
      await fs.symlink(realParent, linkParent, 'dir')
      vi.spyOn(fs, 'realpath').mockRejectedValueOnce(makeErrno('EIO', 'realpath io failure'))
      await expect(
        prepareAntigravityProfile({
          userDataDir: join(linkParent, 'ud'),
          accountId: 'acct-eio-lock',
          userHome,
          platform: 'linux'
        })
      ).rejects.toThrow(paths.AntigravityProfilePathError)
    }
  )
})
