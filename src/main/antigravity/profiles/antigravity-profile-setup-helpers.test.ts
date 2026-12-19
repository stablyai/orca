import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as mergedLink from '../../filesystem/merged-directory-link'
import * as bridge from './antigravity-profile-bridge'
import * as mirror from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'
import * as guard from './antigravity-profile-setup-guard'
import * as rollback from './antigravity-profile-setup-rollback'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'agy-profile-helpers-'))
  dirs.push(dir)
  return dir
}
const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex')
const readText = (p: string) => fs.readFile(p, 'utf8')
const modeOf = async (p: string) => (await fs.lstat(p)).mode & 0o777
const isLink = async (p: string) => (await fs.lstat(p)).isSymbolicLink()
const expectAbsent = (p: string) => expect(fs.lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0
const makeErrno = (code: string, message = code) => Object.assign(new Error(message), { code })

async function makeFixture() {
  const root = await makeTemp()
  const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
  const extGemini = join(userHome, '.gemini')
  const extApp = join(extGemini, 'antigravity-cli')
  await fs.mkdir(extApp, { recursive: true })
  const { profileDir, appDataDir } = await paths.ensureAntigravityProfileDir(
    userDataDir,
    'acct-test',
    { userHome }
  )
  return { root, userDataDir, userHome, extGemini, extApp, profileDir, appDataDir }
}

function makeCopyCtx(
  dir: string,
  extCtx: mirror.ExternalBridgeContext,
  manifest: mirror.BridgeManifest = {}
) {
  const warnings: string[] = []
  const fatals: unknown[] = []
  const writtenCopies: rollback.WrittenCopyRecord[] = []
  const warn = (e: unknown) => void warnings.push(bridge.errorMessage(e))
  const recordFatal = (e: unknown) => {
    fatals.push(e)
    warn(e)
  }
  const failPathOrWarn = (e: unknown) => {
    if (e instanceof paths.AntigravityProfilePathError) {
      fatals.push(e)
    }
    warn(e)
  }
  const ctx: rollback.CopyPassContext = {
    dir,
    extCtx,
    manifest,
    initialManifest: { ...manifest },
    copyOpts: { extCtx, budget: mirror.createManifestSizeBudget(manifest) },
    warnings,
    writtenCopies,
    warn,
    recordFatal,
    failPathOrWarn
  }
  return { ctx, warnings, fatals, writtenCopies }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-setup helpers', () => {
  it.skipIf(process.platform === 'win32')(
    'preserves concurrently CLI-created installation_id with true atomic O_EXCL fallback when hard links are unsupported',
    async () => {
      const { extGemini, extApp, profileDir, appDataDir } = await makeFixture()
      const srcPath = join(extApp, 'installation_id')
      await fs.writeFile(srcPath, 'ext-seed-id')
      const geminiRoot = await bridge.resolveExternalGeminiRoot(extGemini)
      const read = await bridge.readExternalSourceFile(geminiRoot, srcPath)
      const extCtx: mirror.ExternalBridgeContext = {
        userGemini: extGemini,
        geminiRoot,
        platform: 'linux'
      }
      const instDst = join(appDataDir, 'installation_id')

      // Race test: simulate CLI creating installation_id right as hard-link fallback runs
      const { ctx, fatals } = makeCopyCtx(profileDir, extCtx)
      const origLstatIfPresent = mergedLink.lstatIfPresent
      const origOpen = fs.open
      let linkFailed = false
      let cliCreated = false
      vi.spyOn(fs, 'link').mockImplementation(async () => {
        linkFailed = true
        throw makeErrno('EOPNOTSUPP', 'hard links unsupported')
      })
      vi.spyOn(mergedLink, 'lstatIfPresent').mockImplementation(async (p) => {
        if (linkFailed && !cliCreated && p === instDst) {
          cliCreated = true
          await fs.writeFile(instDst, 'cli-created-id', { mode: 0o644 })
          return undefined
        }
        return origLstatIfPresent(p)
      })
      vi.spyOn(fs, 'open').mockImplementation(async (p, flags, mode) => {
        if (linkFailed && !cliCreated && String(p) === instDst) {
          cliCreated = true
          await fs.writeFile(instDst, 'cli-created-id', { mode: 0o644 })
        }
        return origOpen(p, flags, mode)
      })

      await rollback.applySeedOnceFile(ctx, 'antigravity-cli/installation_id', read, 0o400)
      vi.restoreAllMocks()
      expect(fatals).toEqual([])
      expect(cliCreated).toBe(true)
      expect(await readText(instDst)).toBe('cli-created-id')
      expect(await modeOf(instDst)).toBe(0o644)

      // Clean fallback when absent: writes atomically, applies mode 0o400, and leaves no temp files
      await fs.rm(instDst)
      const { ctx: ctx2, fatals: fatals2 } = makeCopyCtx(profileDir, extCtx)
      vi.spyOn(fs, 'link').mockRejectedValueOnce(makeErrno('EOPNOTSUPP', 'hard links unsupported'))
      await rollback.applySeedOnceFile(ctx2, 'antigravity-cli/installation_id', read, 0o400)
      vi.restoreAllMocks()
      expect(fatals2).toEqual([])
      expect(await readText(instDst)).toBe('ext-seed-id')
      expect(await modeOf(instDst)).toBe(0o400)
      expect((await fs.readdir(appDataDir)).filter((n) => n.endsWith('.tmp'))).toEqual([])

      // Partial O_EXCL write failure cleans up the destination and records fatal error
      await fs.rm(instDst)
      const { ctx: ctx3, fatals: fatals3 } = makeCopyCtx(profileDir, extCtx)
      vi.spyOn(fs, 'link').mockRejectedValueOnce(makeErrno('EOPNOTSUPP', 'hard links unsupported'))
      const realOpen = fs.open
      vi.spyOn(fs, 'open').mockImplementation(async (p, flags, mode) => {
        const handle = await realOpen(p, flags, mode)
        if (String(p) === instDst) {
          vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(makeErrno('ENOSPC', 'no space'))
        }
        return handle
      })
      await rollback.applySeedOnceFile(ctx3, 'antigravity-cli/installation_id', read, 0o400)
      vi.restoreAllMocks()
      expect(fatals3.length).toBe(1)
      await expectAbsent(instDst)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'excludes mcp_oauth_tokens.json and variants by both name and inode across symlinks, hard links, and cached copies',
    async () => {
      const { extGemini, extApp } = await makeFixture()
      await fs.mkdir(join(extGemini, 'config'), { recursive: true })
      expect(bridge.isExcludedAntigravityProfileName('mcp_oauth_tokens.json')).toBe(true)
      expect(bridge.isExcludedExternalPath('antigravity-cli/mcp_oauth_tokens.json')).toBe(true)
      expect(bridge.isExcludedExternalPath('antigravity-cli/mcp_oauth_tokens.json.tmp')).toBe(true)
      expect(bridge.isExcludedExternalPath('config/MCP_OAUTH_TOKENS.JSON.bak')).toBe(true)

      const tokPath = join(extApp, 'mcp_oauth_tokens.json')
      const tokBak = join(extApp, 'mcp_oauth_tokens.json.bak')
      await fs.writeFile(tokPath, '{"tok":"secret"}', { mode: 0o600 })
      await fs.writeFile(tokBak, '{"tok":"backup"}', { mode: 0o600 })

      // Symlink alias from config/config.json -> ../antigravity-cli/mcp_oauth_tokens.json
      const cfgLink = join(extGemini, 'config', 'config.json')
      await fs.symlink(tokPath, cfgLink)
      const root1 = await bridge.resolveExternalGeminiRoot(extGemini)
      expect((await bridge.validateExternalSource(root1, cfgLink, 'file')).status).toBe('rejected')
      expect((await bridge.readExternalSourceFile(root1, cfgLink)).status).toBe('rejected')

      // Hard-link alias from config/config.json -> mcp_oauth_tokens.json (and variant .bak)
      await fs.rm(cfgLink)
      await fs.link(tokPath, cfgLink)
      const bakHard = join(extGemini, 'config', 'hooks.json')
      await fs.link(tokBak, bakHard)
      const root2 = await bridge.resolveExternalGeminiRoot(extGemini)
      expect((await bridge.validateExternalSource(root2, cfgLink, 'file')).status).toBe('rejected')
      expect((await bridge.readExternalSourceFile(root2, cfgLink)).status).toBe('rejected')
      expect((await bridge.validateExternalSource(root2, bakHard, 'file')).status).toBe('rejected')

      // Reused cached copy subsequently hard-linked to mcp_oauth_tokens.json is rejected on refresh
      const cleanSrc = join(extGemini, 'GEMINI.md')
      await fs.writeFile(cleanSrc, '# clean')
      const cached = await bridge.readExternalSourceFile(root2, cleanSrc)
      expect(cached.status).toBe('ok')
      await fs.rm(tokPath)
      await fs.link(cleanSrc, tokPath)
      const refreshedRoot = await bridge.resolveExternalGeminiRoot(extGemini)
      if (cached.status === 'ok') {
        expect(await guard.isExcludedCachedCopy(refreshedRoot, cached)).toBe(true)
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'fails closed during Windows manifest lockout when existing copy trees contain stale symlinks, unreadable dirs, or exceed caps',
    async () => {
      const { root, extGemini, profileDir } = await makeFixture()
      const geminiRoot = await bridge.resolveExternalGeminiRoot(extGemini)
      const outside = join(root, 'outside-secret.md')
      await fs.writeFile(outside, 'secret')
      const targets = { copies: ['config/hooks.json'], dirs: ['skills'], history: [] }

      // Clean Windows copy tree passes read-only lockout inspection
      const skillsDir = join(profileDir, 'skills')
      await fs.mkdir(join(skillsDir, 'nested'), { recursive: true })
      await fs.writeFile(join(skillsDir, 'nested', 'ok.md'), '# ok')
      await expect(
        guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets)
      ).resolves.toBeUndefined()

      // Stale escaping symlink inside skills/ not present in current mirrors fails closed without mutating
      const staleLink = join(skillsDir, 'nested', 'old.md')
      await fs.symlink(outside, staleLink)
      await expect(
        guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets)
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      expect(await isLink(staleLink)).toBe(true)
      await fs.rm(staleLink)

      // Cap hits (entry, depth, dir) fail closed instead of leaving unverified copy trees
      await expect(
        guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets, {
          maxEntries: 1
        })
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      await expect(
        guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets, {
          maxDepth: 0
        })
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      await expect(
        guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets, {
          maxDirs: 1
        })
      ).rejects.toThrow(paths.AntigravityProfilePathError)

      // Unreadable directory inside copy tree fails closed (non-root only)
      if (!isRoot()) {
        const lockedDir = join(skillsDir, 'locked')
        await fs.mkdir(lockedDir, { mode: 0o000 })
        try {
          await expect(
            guard.assertLockoutProfileSafe(profileDir, 'win32', geminiRoot, new Map(), targets)
          ).rejects.toThrow(paths.AntigravityProfilePathError)
        } finally {
          await fs.chmod(lockedDir, 0o700)
        }
      }
    }
  )

  it('stops before replacing owned copies on non-ENOENT snapshot errors so rollback never deletes v1', async () => {
    const { extGemini, profileDir } = await makeFixture()
    const geminiRoot = await bridge.resolveExternalGeminiRoot(extGemini)
    const extCtx: mirror.ExternalBridgeContext = {
      userGemini: extGemini,
      geminiRoot,
      platform: 'win32'
    }

    // 1. Standalone copy: owned hooks v1 + transient EIO on snapshot read stops before replacing v1
    const hooksRel = 'config/hooks.json'
    const hooksDst = join(profileDir, 'config', 'hooks.json')
    await fs.mkdir(join(profileDir, 'config'), { recursive: true })
    await fs.writeFile(hooksDst, '{"v":1}')
    const manifest1: mirror.BridgeManifest = { [hooksRel]: sha256Hex('{"v":1}') }
    const before1 = JSON.stringify(manifest1)
    const {
      ctx: ctx1,
      fatals: fatals1,
      writtenCopies: written1
    } = makeCopyCtx(profileDir, extCtx, manifest1)
    vi.spyOn(paths, 'readRegularNoFollowBounded').mockImplementationOnce(async () => {
      throw makeErrno('EIO', 'transient snapshot read error')
    })
    const v2Read: bridge.BoundedReadOutcome = {
      status: 'ok',
      realPath: join(extGemini, 'config', 'hooks.json'),
      dev: 1n,
      ino: 2n,
      bytes: Buffer.from('{"v":2}')
    }
    await rollback.applyManagedCopyFile(ctx1, hooksRel, v2Read, 0o444)
    vi.spyOn(paths, 'writeDurableFile').mockRejectedValueOnce(makeErrno('ENOSPC', 'disk full'))
    await rollback
      .saveManifestOrRollback(profileDir, manifest1, before1, written1)
      .catch(() => undefined)
    vi.restoreAllMocks()
    expect(fatals1.length).toBe(1)
    expect(await readText(hooksDst)).toBe('{"v":1}')
    expect(written1).toEqual([])

    // 2. Directory copy: owned skills/a.md v1 + transient EIO on snapshot read stops before replacing v1
    const skillRel = 'skills/a.md'
    const skillDst = join(profileDir, 'skills', 'a.md')
    await fs.mkdir(join(profileDir, 'skills'), { recursive: true })
    await fs.writeFile(skillDst, '# v1')
    const manifest2: mirror.BridgeManifest = { [skillRel]: sha256Hex('# v1') }
    const before2 = JSON.stringify(manifest2)
    const {
      ctx: ctx2,
      fatals: fatals2,
      writtenCopies: written2
    } = makeCopyCtx(profileDir, extCtx, manifest2)
    vi.spyOn(paths, 'readRegularNoFollowBounded').mockImplementationOnce(async () => {
      throw makeErrno('EIO', 'dir snapshot read error')
    })
    const scannedDir: mirror.ScannedMirrorDir = {
      status: 'ok',
      files: [
        {
          relPath: skillRel,
          srcPath: join(extGemini, 'skills', 'a.md'),
          realPath: join(extGemini, 'skills', 'a.md'),
          dev: 1n,
          ino: 3n,
          bytes: Buffer.from('# v2')
        }
      ],
      skipped: new Set(),
      rejected: new Set(),
      complete: true,
      warnings: []
    }
    await rollback.applyWindowsMirrorDir(ctx2, 'skills', scannedDir, false)
    vi.spyOn(paths, 'writeDurableFile').mockRejectedValueOnce(makeErrno('ENOSPC', 'disk full'))
    await rollback
      .saveManifestOrRollback(profileDir, manifest2, before2, written2)
      .catch(() => undefined)
    vi.restoreAllMocks()
    expect(fatals2.length).toBe(1)
    expect(await readText(skillDst)).toBe('# v1')
    expect(written2).toEqual([])

    // 3. Genuine ENOENT (brand-new file) + manifest ENOSPC rolls back and unlinks new file cleanly
    await fs.rm(hooksDst)
    const manifest3: mirror.BridgeManifest = {}
    const { ctx: ctx3, writtenCopies: written3 } = makeCopyCtx(profileDir, extCtx, manifest3)
    await rollback.applyManagedCopyFile(ctx3, hooksRel, v2Read, 0o600)
    expect(await readText(hooksDst)).toBe('{"v":2}')
    vi.spyOn(paths, 'writeDurableFile').mockRejectedValueOnce(makeErrno('ENOSPC', 'disk full'))
    await expect(
      rollback.saveManifestOrRollback(
        profileDir,
        manifest3,
        '{}',
        written3,
        new Error('primary failure')
      )
    ).rejects.toBeInstanceOf(AggregateError)
    vi.restoreAllMocks()
    await expectAbsent(hooksDst)
  })

  it.skipIf(process.platform === 'win32')(
    'rechecks destination on rejected history sync and fails closed when an unsafe symlink remains or lstat errors',
    async () => {
      const { root, extGemini, extApp, profileDir, appDataDir } = await makeFixture()
      const extBrain = join(extApp, 'brain')
      await fs.mkdir(extBrain, { recursive: true })
      const geminiRoot = await bridge.resolveExternalGeminiRoot(extGemini)
      const scanned = await bridge.validateExternalSource(geminiRoot, extBrain, 'dir')
      const extCtx: mirror.ExternalBridgeContext = {
        userGemini: extGemini,
        geminiRoot,
        platform: 'linux'
      }

      // Escaping symlink still exists even though callback claimed rejected + detached: true
      const outside = join(root, 'escaped-brain')
      await fs.mkdir(outside, { recursive: true })
      const brainLink = join(appDataDir, 'brain')
      await fs.symlink(outside, brainLink, 'dir')
      const { ctx: ctx1, fatals: fatals1 } = makeCopyCtx(profileDir, extCtx)
      await expect(
        guard.syncBridgeLink(ctx1, 'antigravity-cli/brain', scanned, true, async () => ({
          status: 'rejected',
          reason: 'Link target changed',
          detached: true
        }))
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      expect(fatals1.length).toBe(1)

      // Non-ENOENT lstat failure on rejected history destination also fails closed
      const origLstatIfPresent = mergedLink.lstatIfPresent
      const { ctx: ctx2 } = makeCopyCtx(profileDir, extCtx)
      vi.spyOn(mergedLink, 'lstatIfPresent').mockImplementation(async (p) => {
        if (p === brainLink) {
          throw makeErrno('EIO', 'lstat io error')
        }
        return origLstatIfPresent(p)
      })
      await expect(
        guard.syncBridgeLink(ctx2, 'antigravity-cli/brain', scanned, true, async () => ({
          status: 'rejected',
          reason: 'Link target changed',
          detached: true
        }))
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      vi.restoreAllMocks()

      // When destination link is genuinely gone, rejected history sync warns without failing closed
      await fs.rm(brainLink)
      const { ctx: ctx3, warnings: warnings3, fatals: fatals3 } = makeCopyCtx(profileDir, extCtx)
      await expect(
        guard.syncBridgeLink(ctx3, 'antigravity-cli/brain', scanned, true, async () => ({
          status: 'rejected',
          reason: 'Link target changed',
          detached: true
        }))
      ).resolves.toBeUndefined()
      expect(fatals3).toEqual([])
      expect(warnings3).toContain('Link target changed')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'binds reused scans to exact normalized homes or proven disk identity without case-folding distinct homes',
    async () => {
      const root = await makeTemp()
      const upperHome = join(root, 'Home')
      const lowerHome = join(root, 'home')
      const aliasHome = join(root, 'home-alias')
      await fs.mkdir(join(upperHome, '.gemini'), { recursive: true })
      await fs.mkdir(join(lowerHome, '.gemini'), { recursive: true })
      await fs.symlink(upperHome, aliasHome, 'dir')
      const [s1, s2] = await Promise.all([
        fs.stat(upperHome, { bigint: true }),
        fs.stat(lowerHome, { bigint: true })
      ])
      const caseSensitiveFs = s1.dev !== s2.dev || s1.ino !== s2.ino

      const scanDarwin: { userHome: string; userGemini: string; platform: NodeJS.Platform } = {
        userHome: upperHome,
        userGemini: join(upperHome, '.gemini'),
        platform: 'darwin'
      }
      if (caseSensitiveFs) {
        await expect(
          guard.assertExternalBridgeMatches(scanDarwin, lowerHome, 'darwin')
        ).rejects.toThrow(paths.AntigravityProfilePathError)
        await expect(
          guard.assertExternalBridgeMatches(
            { ...scanDarwin, platform: 'win32' },
            lowerHome,
            'win32'
          )
        ).rejects.toThrow(paths.AntigravityProfilePathError)
      }

      // Exact normalized match and proven same-directory alias succeed; platform/userGemini mismatch reject
      await expect(
        guard.assertExternalBridgeMatches(scanDarwin, join(upperHome, '.', 'sub', '..'), 'darwin')
      ).resolves.toBeUndefined()
      await expect(
        guard.assertExternalBridgeMatches(scanDarwin, aliasHome, 'darwin')
      ).resolves.toBeUndefined()
      await expect(
        guard.assertExternalBridgeMatches(scanDarwin, upperHome, 'linux')
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      await expect(
        guard.assertExternalBridgeMatches(
          { userHome: upperHome, userGemini: join(lowerHome, '.gemini'), platform: 'darwin' },
          upperHome,
          'darwin'
        )
      ).rejects.toThrow(paths.AntigravityProfilePathError)

      // Conservative queue-key case folding remains separate in resolveProfileQueueKey
      const ud = join(root, 'ud')
      const [k1, k2] = await Promise.all([
        guard.resolveProfileQueueKey(ud, 'acct-Case', 'darwin'),
        guard.resolveProfileQueueKey(ud, 'ACCT-CASE', 'darwin')
      ])
      expect(k1).toBe(k2)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves unlink EIO when rmdir fallback returns ENOTDIR on a surviving external symlink',
    async () => {
      const { extGemini, extApp, appDataDir } = await makeFixture()
      const geminiRoot = await bridge.resolveExternalGeminiRoot(extGemini)
      const extCtx: mirror.ExternalBridgeContext = {
        userGemini: extGemini,
        geminiRoot,
        platform: 'linux'
      }
      const instLink = join(appDataDir, 'installation_id')
      await fs.symlink(join(extApp, 'installation_id'), instLink)
      const origUnlink = fs.unlink
      vi.spyOn(fs, 'unlink').mockImplementationOnce(async (p) => {
        if (String(p) === instLink) {
          throw makeErrno('EIO', 'transient unlink io error')
        }
        return origUnlink(p)
      })
      await expect(
        mirror.detachExternalLink(instLink, extCtx, 'antigravity-cli/installation_id', true)
      ).rejects.toThrow(paths.AntigravityProfilePathError)
      expect(await isLink(instLink)).toBe(true)
    }
  )
})
