import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../antigravity-cli-settings'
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
const expectPathErr = (p: Promise<unknown>) =>
  expect(p).rejects.toThrow(paths.AntigravityProfilePathError)
const readText = (p: string) => fs.readFile(p, 'utf8')
const modeOf = async (p: string) => (await fs.lstat(p)).mode & 0o777
const isLink = async (p: string) => (await fs.lstat(p)).isSymbolicLink()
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
    await fs.writeFile(join(extGemini, 'config', 'config.json'), '{"swarm":false}')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[1]}')
    await fs.writeFile(join(extApp, 'mcp_oauth_tokens.json'), '{"tok":"ext"}')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-win-1')
    await fs.writeFile(join(extApp, 'antigravity-oauth-token'), credential('external'))
    expect(isExcludedAntigravityProfileName('antigravity-oauth-token')).toBe(true)

    const beforeExt = await snapshotTree(extGemini)
    const first = await prep('acct-win', 'win32')
    expect(first.warnings).toEqual([])
    const hooksPath = join(first.profileDir, 'config', 'hooks.json')
    const skillPath = join(first.profileDir, 'config', 'skills', 'demo', 'SKILL.md')
    expect((await modeOf(hooksPath)) & 0o222).toBe(0)
    expect(await readText(hooksPath)).toBe('{"hooks":[1]}')
    expect(await readText(join(first.profileDir, 'config', 'config.json'))).toBe('{"swarm":false}')
    expect(await readText(skillPath)).toBe('# v1')
    expect(await readText(join(first.appDataDir, 'installation_id'))).toBe('inst-win-1')
    await expectAbsent(join(first.appDataDir, 'mcp_oauth_tokens.json'))
    await expectAbsent(join(first.appDataDir, 'antigravity-oauth-token'))

    const geminiDst = join(first.profileDir, 'GEMINI.md')
    await fs.writeFile(geminiDst, '# private edit')
    await fs.writeFile(join(extGemini, 'GEMINI.md'), '# upstream v2')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[2]}')
    await fs.writeFile(join(extGemini, 'config', 'skills', 'demo', 'SKILL.md'), '# v2')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-win-2')
    const second = await prep('acct-win', 'win32')
    expect(second.warnings).toEqual([])
    expect(await readText(geminiDst)).toBe('# private edit')
    expect(await readText(hooksPath)).toBe('{"hooks":[2]}')
    expect((await modeOf(hooksPath)) & 0o222).toBe(0)
    expect(await readText(skillPath)).toBe('# v2')
    expect(await readText(join(first.appDataDir, 'installation_id'))).toBe('inst-win-1')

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
    const unifiedFlag = join(repaired.appDataDir, 'antigravity-oauth-token-unified-session')
    expect((await fs.lstat(unifiedFlag)).isFile()).toBe(true)

    await fs.rm(join(extGemini, 'config', 'hooks.json'))
    await fs.rm(join(extApp, 'installation_id'))
    const third = await prep('acct-win', 'win32')
    expect(third.warnings).toEqual([])
    await expectAbsent(hooksPath)
    expect(await readText(join(first.appDataDir, 'installation_id'))).toBe('inst-win-1')
    expect(await readText(join(extApp, 'antigravity-oauth-token'))).toBe(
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
      await fs.writeFile(join(extGemini, 'config', 'config.json'), '{"swarm":false}')
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":[1]}')
      await fs.writeFile(join(extApp, 'settings.json'), '{"theme":"dark"}')
      await fs.writeFile(join(extApp, 'mcp_oauth_tokens.json'), '{"tok":"ext"}')
      await fs.writeFile(join(extApp, 'installation_id'), 'inst-123')
      await fs.writeFile(join(extApp, 'antigravity-oauth-token'), credential('external'), {
        mode: 0o600
      })
      await fs.writeFile(join(extApp, '.cli-server.json'), '{"port":1}')
      await fs.writeFile(join(extApp, 'conversations', 'c1.json'), '{}')
      await fs.writeFile(join(extApp, 'brain', 'b1.md'), '# brain')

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
      expect(await isLink(join(res.profileDir, 'config', 'skills', 'demo', 'SKILL.md'))).toBe(true)
      expect(await isLink(join(res.profileDir, 'GEMINI.md'))).toBe(true)
      expect(await isLink(join(res.appDataDir, 'settings.json'))).toBe(true)

      const configDst = join(res.profileDir, 'config', 'config.json')
      expect(await isLink(configDst)).toBe(false)
      expect(await modeOf(configDst)).toBe(0o600)
      expect(await readText(configDst)).toBe('{"swarm":false}')
      const hooksDst = join(res.profileDir, 'config', 'hooks.json')
      expect(await isLink(hooksDst)).toBe(false)
      expect(await modeOf(hooksDst)).toBe(0o400)
      const instDst = join(res.appDataDir, 'installation_id')
      expect(await isLink(instDst)).toBe(false)
      expect(await modeOf(instDst)).toBe(0o400)

      expect(await isLink(join(res.appDataDir, 'conversations'))).toBe(false)
      expect(await readText(join(res.appDataDir, 'conversations', 'keep.json'))).toBe(
        '{"local":true}'
      )
      expect(await isLink(join(res.appDataDir, 'brain'))).toBe(true)
      await expectAbsent(join(res.appDataDir, 'mcp_oauth_tokens.json'))
      await expectAbsent(join(res.appDataDir, 'antigravity-oauth-token'))
      await expectAbsent(join(res.appDataDir, '.cli-server.json'))
      await expectAbsent(join(res.appDataDir, 'cache'))
      expect(await snapshotTree(extGemini)).toEqual(beforeExt)

      await fs.writeFile(configDst, '{"swarm":true}')
      expect(await readText(join(extGemini, 'config', 'config.json'))).toBe('{"swarm":false}')
      expect((await prep('acct-posix', 'linux', { externalBridge: scan })).warnings).toEqual([])
      expect(await readText(configDst)).toBe('{"swarm":true}')
      const ownApp = join(firstPre, '..', '..', 'acct-own-id', 'antigravity-cli')
      await fs.mkdir(ownApp, { recursive: true })
      await fs.writeFile(join(ownApp, 'installation_id'), 'own-agy-id', { mode: 0o644 })
      const ownRes = await prep('acct-own-id', 'linux', { externalBridge: scan })
      expect(ownRes.warnings).toEqual([])
      expect(await readText(join(ownRes.appDataDir, 'installation_id'))).toBe('own-agy-id')
      expect(await modeOf(join(ownRes.appDataDir, 'installation_id'))).toBe(0o644)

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

    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":2}')
    await fs.writeFile(join(extGemini, 'config', 'config.json'), '{"v":1}')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-during-outage')
    await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(extGemini, 'skills', 'fresh.md'), '# fresh')
    await fs.writeFile(join(extGemini, 'GEMINI.md'), '# gemini')

    const useChmod = process.platform !== 'win32' && !isRoot()
    await (useChmod ? fs.chmod(mfPath, 0o000) : fs.writeFile(mfPath, '{corrupt'))
    try {
      const during = await prep('acct-unreadable', plat)
      expect(during.warnings.length).toBeGreaterThan(0)
      expect(await readText(join(first.profileDir, 'config', 'hooks.json'))).toBe('{"v":1}')
      await expectAbsent(join(first.profileDir, 'config', 'config.json'))
      await expectAbsent(join(first.appDataDir, 'installation_id'))
      await expectAbsent(join(first.profileDir, 'skills', 'fresh.md'))
      await expectAbsent(join(first.profileDir, 'GEMINI.md'))
    } finally {
      await (useChmod ? fs.chmod(mfPath, 0o600) : fs.writeFile(mfPath, originalManifest))
    }

    expect(await readText(mfPath)).toBe(originalManifest)
    const recovered = await prep('acct-unreadable', plat)
    expect(recovered.warnings).toEqual([])
    expect(await readText(join(first.profileDir, 'config', 'hooks.json'))).toBe('{"v":2}')
    expect(await readText(join(first.profileDir, 'config', 'config.json'))).toBe('{"v":1}')
    expect(await readText(join(first.appDataDir, 'installation_id'))).toBe('inst-during-outage')
    expect(await readText(join(first.profileDir, 'skills', 'fresh.md'))).toBe('# fresh')

    await fs.writeFile(join(extGemini, 'config', 'config.json'), '{"v":2}')
    await fs.writeFile(join(extApp, 'installation_id'), 'inst-after-recovery')
    const updated = await prep('acct-unreadable', plat)
    expect(updated.warnings).toEqual([])
    expect(await readText(join(first.profileDir, 'config', 'config.json'))).toBe('{"v":2}')
    expect(await readText(join(first.appDataDir, 'installation_id'))).toBe('inst-during-outage')
  })

  it('recomputes manifest capacity after directory reconciliation and rolls back when manifest save fails', async () => {
    const { userDataDir, extGemini, extApp, prep } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config'), { recursive: true })
    await fs.mkdir(extApp, { recursive: true })
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    const origWrite = paths.writeDurableFile
    const failManifestEnospc = (before?: () => Promise<void>) =>
      vi.spyOn(paths, 'writeDurableFile').mockImplementation(async (target, data, mode) => {
        if (target.endsWith(bridge.BRIDGE_MANIFEST_FILE)) {
          await before?.()
          throw makeErrno('ENOSPC', 'No space left on device')
        }
        return origWrite(target, data, mode)
      })
    failManifestEnospc()
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    await expectAbsent(
      join(paths.antigravityProfileDir(userDataDir, 'acct-save-fail'), 'config', 'hooks.json')
    )
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":2}')
    const afterFreshRetry = await prep('acct-save-fail', 'win32')
    expect(afterFreshRetry.warnings).toEqual([])
    const saveHooks = join(afterFreshRetry.profileDir, 'config', 'hooks.json')
    expect(await readText(saveHooks)).toBe('{"v":2}')

    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":3}')
    failManifestEnospc()
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    expect(await readText(saveHooks)).toBe('{"v":2}')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":4}')
    const afterUpdateRetry = await prep('acct-save-fail', 'win32')
    expect(afterUpdateRetry.warnings).toEqual([])
    expect(await readText(saveHooks)).toBe('{"v":4}')
    await fs.rm(join(extGemini, 'config', 'hooks.json'))
    expect((await prep('acct-save-fail', 'win32')).warnings).toEqual([])
    await expectAbsent(saveHooks)
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":5}')
    failManifestEnospc(async () => {
      await fs.chmod(saveHooks, 0o600)
      await fs.writeFile(saveHooks, '{"private":true}')
    })
    await expect(prep('acct-save-fail', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    expect(await readText(saveHooks)).toBe('{"private":true}')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

    // Leave exactly 120 bytes free with retained unrelated keys so skills/a.md (81 B) and
    // config/config.json (88 B) each fit alone but overflow combined after directory reconciliation.
    const base = await prep('acct-cap', 'win32')
    const nearFull: mirror.BridgeManifest = {}
    const pad = 'k'.repeat(2000)
    for (let i = 0; i < 2009; i += 1) {
      nearFull[`retained/${pad}-${String(i).padStart(4, '0')}.md`] = 'a'.repeat(64)
    }
    const loaded = await mirror.loadBridgeManifest(base.profileDir)
    Object.assign(nearFull, loaded.manifest)
    const remaining =
      mirror.BRIDGE_MANIFEST_MAX_BYTES - Buffer.byteLength(JSON.stringify(nearFull), 'utf8')
    const padLen = remaining - 120 - (',"":""'.length + 'retained/.md'.length + 64)
    nearFull[`retained/${'p'.repeat(padLen)}.md`] = 'a'.repeat(64)
    expect(
      mirror.BRIDGE_MANIFEST_MAX_BYTES - Buffer.byteLength(JSON.stringify(nearFull), 'utf8')
    ).toBe(120)
    await mirror.saveBridgeManifest(base.profileDir, nearFull)

    await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(extGemini, 'skills', 'a.md'), '# skill a')
    await fs.writeFile(join(extGemini, 'config', 'config.json'), '{"overCap":true}')
    const capped = await prep('acct-cap', 'win32')
    expect(capped.warnings.some((w) => w.includes('size limit'))).toBe(true)
    expect(await readText(join(base.profileDir, 'skills', 'a.md'))).toBe('# skill a')
    await expectAbsent(join(base.profileDir, 'config', 'config.json'))
    const afterCap = await mirror.loadBridgeManifest(base.profileDir)
    expect(afterCap.status).toBe('ok')
    expect(afterCap.manifest['skills/a.md']).toBeDefined()
    expect(afterCap.manifest['config/config.json']).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32' || isRoot())(
    'rejects cleanly on fatal copy-destination symlink detachment failure without leaving an external hooks link usable',
    async () => {
      const { userDataDir, extGemini, extApp, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
      await fs.mkdir(extApp, { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"hooks":["safe"]}')
      await fs.writeFile(join(extGemini, 'skills', 'sibling.md'), '# sibling')
      await fs.writeFile(join(extApp, 'installation_id'), 'inst-sibling')

      const profileDir = paths.antigravityProfileDir(userDataDir, 'acct-detach')
      const configDir = join(profileDir, 'config')
      await fs.mkdir(configDir, { recursive: true })
      const hooksLink = join(configDir, 'hooks.json')
      await fs.symlink(join(extGemini, 'config', 'hooks.json'), hooksLink)
      await fs.chmod(configDir, 0o500)

      try {
        await expectPathErr(prep('acct-detach', 'linux'))
        expect(await isLink(hooksLink)).toBe(true)
        const afterFail = await mirror.loadBridgeManifest(profileDir)
        expect(afterFail.status).toBe('ok')
        expect(afterFail.manifest['skills/sibling.md']).toBe('symlink')
      } finally {
        await fs.chmod(configDir, 0o700)
      }

      const recovered = await prep('acct-detach', 'linux')
      expect(recovered.warnings).toEqual([])
      expect(await isLink(hooksLink)).toBe(false)
      expect(await modeOf(hooksLink)).toBe(0o400)
      expect(await readText(hooksLink)).toBe('{"hooks":["safe"]}')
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

      const userDataViaLink = join(linkParent, 'missing-user-data')
      const userDataViaReal = join(realParent, 'missing-user-data')
      const resolvedKeys: string[] = []
      let onAllKeysResolved: (() => void) | undefined
      const allKeysResolved = new Promise<void>((r) => {
        onAllKeysResolved = r
      })
      const origKey = guard.resolveProfileQueueKey
      vi.spyOn(guard, 'resolveProfileQueueKey').mockImplementation(async (...args) => {
        const key = await origKey(...args)
        resolvedKeys.push(key)
        if (resolvedKeys.length === 3) {
          onAllKeysResolved?.()
        }
        return key
      })

      let enteredCritical = 0
      let activeCritical = 0
      let maxConcurrentCritical = 0
      let onContenderEntered: (() => void) | undefined
      const contenderEntered = new Promise<string>((r) => {
        onContenderEntered = () => r('contender-entered')
      })
      const origCollect = bridge.collectExcludedCredentialInodes
      vi.spyOn(bridge, 'collectExcludedCredentialInodes').mockImplementation(async (...args) => {
        enteredCritical += 1
        activeCritical += 1
        maxConcurrentCritical = Math.max(maxConcurrentCritical, activeCritical)
        if (enteredCritical > 1) {
          onContenderEntered?.()
        }
        try {
          return await origCollect(...args)
        } finally {
          activeCritical -= 1
        }
      })

      let activeLoad = 0
      let maxConcurrentLoad = 0
      let releaseFirst: (() => void) | undefined
      let firstEntered: (() => void) | undefined
      const enteredPromise = new Promise<void>((r) => {
        firstEntered = r
      })
      const gatePromise = new Promise<void>((r) => {
        releaseFirst = r
      })
      const origLoad = mirror.loadBridgeManifest
      let loadCalls = 0
      vi.spyOn(mirror, 'loadBridgeManifest').mockImplementation(async (dir) => {
        loadCalls += 1
        activeLoad += 1
        maxConcurrentLoad = Math.max(maxConcurrentLoad, activeLoad)
        try {
          if (loadCalls === 1) {
            firstEntered?.()
            await gatePromise
          }
          return await origLoad(dir)
        } finally {
          activeLoad -= 1
        }
      })

      const p1 = prepareAntigravityProfile({
        userDataDir: userDataViaLink,
        accountId: 'acct-first',
        userHome,
        platform: 'darwin',
        externalBridge: scanA
      })
      let p2: ReturnType<typeof prepareAntigravityProfile>
      let p3: ReturnType<typeof prepareAntigravityProfile>
      try {
        await enteredPromise
        expect(resolvedKeys).toHaveLength(1)
        const heldKey = resolvedKeys[0]
        expect(enteredCritical).toBe(1)

        p2 = prepareAntigravityProfile({
          userDataDir: userDataViaLink,
          accountId: 'acct-first',
          userHome,
          platform: 'darwin',
          externalBridge: scanB
        })
        p3 = prepareAntigravityProfile({
          userDataDir: userDataViaReal,
          accountId: 'ACCT-FIRST',
          userHome,
          platform: 'darwin',
          externalBridge: scanB
        })
        const barrier = await Promise.race([
          allKeysResolved.then(() => 'keys-resolved'),
          contenderEntered
        ])
        for (let i = 0; i < 6; i += 1) {
          await Promise.resolve()
        }
        expect(barrier).toBe('keys-resolved')
        expect(resolvedKeys).toEqual([heldKey, heldKey, heldKey])
        expect(enteredCritical).toBe(1)
        expect(loadCalls).toBe(1)
      } finally {
        releaseFirst?.()
      }

      const [r1, r2, r3] = await Promise.all([p1, p2, p3])
      expect(enteredCritical).toBe(3)
      expect(loadCalls).toBe(3)
      expect(maxConcurrentCritical).toBe(1)
      expect(maxConcurrentLoad).toBe(1)
      expect(r1.warnings).toEqual([])
      expect(r2.warnings).toEqual([])
      expect(r3.warnings).toEqual([])
      const loaded = await origLoad(r2.profileDir)
      expect(loaded.status).toBe('ok')
      expect(loaded.manifest['config/hooks.json']).toBeDefined()
      expect(await readText(join(r2.appDataDir, 'installation_id'))).toBe('inst-first-race')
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

      const safeRes = await prep('acct-lockout-unsafe', 'linux')
      expect(safeRes.warnings.length).toBeGreaterThan(0)
      expect(await modeOf(profileDir)).toBe(0o755)
      await expectAbsent(paths.antigravityProfileAppDataDir(profileDir))

      const hooksLink = join(profileDir, 'config', 'hooks.json')
      await fs.symlink(join(extGemini, 'config', 'hooks.json'), hooksLink)
      await expectPathErr(prep('acct-lockout-unsafe', 'linux'))
      expect(await isLink(hooksLink)).toBe(true)

      await fs.rm(hooksLink)
      const outside = join(root, 'outside-brain')
      await fs.mkdir(outside, { recursive: true })
      const appDir = paths.antigravityProfileAppDataDir(profileDir)
      await fs.mkdir(appDir, { recursive: true })
      await fs.symlink(outside, join(appDir, 'brain'), 'dir')
      await expectPathErr(prep('acct-lockout-unsafe', 'linux'))
      expect(await isLink(join(appDir, 'brain'))).toBe(true)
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

      await fs.link(demoSrc, join(extApp, 'antigravity-oauth-token-unified'))
      const res1 = await prep('acct-win-excl', 'win32', { externalBridge: scan })
      expect(res1.warnings.some((w) => w.includes('Excluded credential inode'))).toBe(true)
      await expectAbsent(join(res1.profileDir, 'skills', 'demo.md'))
      expect(await readText(join(res1.profileDir, 'skills', 'keep.md'))).toBe('# keep')
      expect(scan.mirrors.get('skills')?.files.length).toBe(origCount)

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
      expect(await readText(join(res2.profileDir, 'skills', 'keep.md'))).toBe('# keep')
      expect(scan.mirrors.get('skills')?.files.length).toBe(origCount)
    }
  )

  it('rejects reused external bridge scans with mismatched userHome or platform', async () => {
    const { root, userDataDir, userHome, extGemini } = await makeEnv()
    await fs.mkdir(extGemini, { recursive: true })
    const scan = await scanExternalAntigravityBridgeSources(userHome, 'win32')
    const base = { userDataDir, externalBridge: scan }
    await expectPathErr(
      prepareAntigravityProfile({
        ...base,
        accountId: 'acct-mismatch-home',
        userHome: join(root, 'other-home'),
        platform: 'win32'
      })
    )
    await expectPathErr(
      prepareAntigravityProfile({
        ...base,
        accountId: 'acct-mismatch-plat',
        userHome,
        platform: 'linux'
      })
    )
  })

  it.skipIf(process.platform === 'win32')(
    'fails closed on unlink EIO (rmdir ENOTDIR), rejected history detach EACCES, post-write chmod EPERM, and realpath EIO',
    async () => {
      const { root, userDataDir, userHome, extGemini, extApp, prep } = await makeEnv()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      await fs.mkdir(join(extApp, 'brain'), { recursive: true })
      await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')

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
      await expectPathErr(prep('acct-unlink-eio', 'linux'))
      expect(await isLink(instLink)).toBe(true)
      vi.restoreAllMocks()

      const histRes = await prep('acct-hist-eacces', 'linux')
      const brainLink = join(histRes.appDataDir, 'brain')
      expect(await isLink(brainLink)).toBe(true)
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
      await expectPathErr(prep('acct-hist-eacces', 'linux'))
      expect(await isLink(brainLink)).toBe(true)
      vi.restoreAllMocks()
      await fs.rm(join(extApp, 'brain'))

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
      expect((await modeOf(chmodTarget)) & 0o222).toBe(0)

      const realParent = join(root, 'eio-real')
      const linkParent = join(root, 'eio-link')
      await fs.mkdir(realParent, { recursive: true })
      await fs.symlink(realParent, linkParent, 'dir')
      vi.spyOn(fs, 'realpath').mockRejectedValueOnce(makeErrno('EIO', 'realpath io failure'))
      await expectPathErr(
        prepareAntigravityProfile({
          userDataDir: join(linkParent, 'ud'),
          accountId: 'acct-eio-lock',
          userHome,
          platform: 'linux'
        })
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'rejects escaping history symlinks during ordinary setup while preserving unowned links and private dirs',
    async () => {
      const { root, userDataDir, extApp, prep } = await makeEnv()
      const outside = join(root, 'outside-brain')
      const profileDir = paths.antigravityProfileDir(userDataDir, 'acct-unsafe-hist')
      const appDir = paths.antigravityProfileAppDataDir(profileDir)
      await fs.mkdir(outside, { recursive: true })
      await fs.mkdir(join(appDir, 'conversations'), { recursive: true })
      await fs.writeFile(join(appDir, 'conversations', 'private.json'), '{"keep":true}')
      await fs.writeFile(join(profileDir, bridge.BRIDGE_MANIFEST_FILE), '{}')
      const brainLink = join(appDir, 'brain')
      await fs.symlink(outside, brainLink, 'dir')
      await expectPathErr(prep('acct-unsafe-hist', 'linux'))
      expect(await isLink(brainLink)).toBe(true)
      await fs.mkdir(join(extApp, 'brain'), { recursive: true })
      await expectPathErr(prep('acct-unsafe-hist', 'linux'))
      expect(await isLink(brainLink)).toBe(true)
      await fs.rm(brainLink)
      expect((await prep('acct-unsafe-hist', 'linux')).warnings).toEqual([])
      expect(await isLink(brainLink)).toBe(true)
      expect(await readText(join(appDir, 'conversations', 'private.json'))).toBe('{"keep":true}')
    }
  )

  it('emits a warning when a fixed bridge file exceeds the size limit', async () => {
    const { userHome, extGemini, prep } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config'), { recursive: true })
    await fs.writeFile(
      join(extGemini, 'config', 'hooks.json'),
      Buffer.alloc(ANTIGRAVITY_SETTINGS_MAX_BYTES + 1, 0x20)
    )
    const hasWarn = (ws: string[]) =>
      ws.some((w) => w.includes('config/hooks.json') && /oversize/i.test(w))
    const scan = await scanExternalAntigravityBridgeSources(userHome, 'linux')
    expect(hasWarn(scan.warnings)).toBe(true)
    expect(
      hasWarn((await prep('acct-oversize-hooks', 'linux', { externalBridge: scan })).warnings)
    ).toBe(true)
  })
})
