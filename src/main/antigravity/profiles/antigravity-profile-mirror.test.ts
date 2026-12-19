import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { credential } from '../native-account-test-fixtures'
import * as bridge from './antigravity-profile-bridge'
import {
  applyScannedMirrorDir,
  applyScannedPosixLinkDir,
  BRIDGE_MANIFEST_MAX_BYTES,
  BridgeManifestError,
  canSerializeManifestWithinCap,
  createManifestSizeBudget,
  loadBridgeManifest,
  removeOwnedCopyIfUnmodified,
  saveBridgeManifest,
  scanMirrorDirBounded,
  setManifestEntry,
  writeManagedCopy,
  type BridgeManifest,
  type ExternalBridgeContext,
  type ScannedMirrorDir,
  type ScannedMirrorEntry
} from './antigravity-profile-mirror'
import * as paths from './antigravity-profile-paths'

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'agy-profile-mirror-'))
  dirs.push(dir)
  return dir
}
const expectAbsent = (p: string) => expect(fs.lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const readUtf8 = (p: string) => fs.readFile(p, 'utf8')
const isSym = async (p: string) => (await fs.lstat(p)).isSymbolicLink()
const isDir = async (p: string) => (await fs.lstat(p)).isDirectory()
const emptyScan = (status: 'absent' | 'ok' = 'absent', complete = true): ScannedMirrorDir => ({
  status,
  files: [],
  skipped: new Set(),
  rejected: new Set(),
  complete,
  warnings: []
})
const makeBudget = () => ({
  files: 0,
  bytes: 0,
  visitedDirs: 0,
  visitedEntries: 0,
  exhausted: false
})
const makeErrno = (code: string, message = code) => Object.assign(new Error(message), { code })
const scanSkills = (ext: ExternalBridgeContext, mode: 'copy' | 'link') =>
  scanMirrorDirBounded(
    { geminiRoot: ext.geminiRoot, budget: makeBudget(), platform: ext.platform },
    'skills',
    join(ext.userGemini, 'skills'),
    mode
  )

async function isCaseInsensitiveDir(dir: string): Promise<boolean> {
  const probe = join(dir, 'case-probe')
  await fs.writeFile(probe, 'x')
  try {
    return await fs.stat(join(dir, 'CASE-PROBE')).then(
      () => true,
      () => false
    )
  } finally {
    await fs.rm(probe, { force: true })
  }
}

async function makeFixtures(platform: NodeJS.Platform = process.platform) {
  const root = await makeTemp()
  const [profileDir, userGemini] = [join(root, 'profile'), join(root, 'home', '.gemini')]
  await fs.mkdir(profileDir, { recursive: true })
  await fs.mkdir(userGemini, { recursive: true })
  const resolveExt = async (): Promise<ExternalBridgeContext> => ({
    userGemini,
    geminiRoot: await bridge.resolveExternalGeminiRoot(userGemini),
    platform
  })
  return { root, profileDir, userGemini, resolveExt }
}

class CountingSet<T> extends Set<T> {
  hasCalls = 0
  override has(value: T): boolean {
    this.hasCalls += 1
    return super.has(value)
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-manifest and mirror', () => {
  it('enforces symmetric 4 MiB manifest cap, pre-publish cap guard, and exact incremental byte tracking', async () => {
    const { root, profileDir, userGemini, resolveExt } = await makeFixtures('linux')
    const manifest: BridgeManifest = {}
    const budget = createManifestSizeBudget(manifest)
    const assertExact = () =>
      expect(Math.max(2, budget.rawBytes)).toBe(Buffer.byteLength(JSON.stringify(manifest), 'utf8'))

    assertExact()
    setManifestEntry(manifest, 'skills/a"b\\c.md', 'symlink', budget)
    assertExact()
    setManifestEntry(manifest, 'skills/utf8-é.md', 'a'.repeat(64), budget)
    assertExact()
    setManifestEntry(manifest, 'skills/a"b\\c.md', 'b'.repeat(64), budget)
    assertExact()
    setManifestEntry(manifest, 'skills/utf8-é.md', undefined, budget)
    assertExact()
    setManifestEntry(manifest, 'skills/a"b\\c.md', undefined, budget)
    assertExact()

    // Exact perf-scan.md 500-file worst-case tree: 8 x 255-byte nested segments + 80-char prefix
    const eightSegs = Array.from({ length: 8 }, (_, i) => `${'a'.repeat(253)}-${i}`).join('/')
    const namePrefix = 'x'.repeat(80)
    const bigManifest: BridgeManifest = {}
    for (let i = 0; i < 500; i += 1) {
      bigManifest[`skills/${eightSegs}/${namePrefix}f-${i}.md`] = 'symlink'
    }
    const bigBytes = Buffer.byteLength(JSON.stringify(bigManifest), 'utf8')
    expect(bigBytes).toBeGreaterThan(1_048_576)
    expect(bigBytes).toBeLessThan(BRIDGE_MANIFEST_MAX_BYTES)
    await saveBridgeManifest(profileDir, bigManifest)
    const reloaded = await loadBridgeManifest(profileDir)
    expect(reloaded.status).toBe('ok')
    expect(Object.keys(reloaded.manifest)).toHaveLength(500)

    if (process.platform === 'linux') {
      const deepProfile = join(root, 'deep-profile')
      await fs.mkdir(deepProfile, { recursive: true })
      const deepDir = join(userGemini, 'skills', ...eightSegs.split('/'))
      await fs.mkdir(deepDir, { recursive: true })
      await Promise.all(
        Array.from({ length: 500 }, (_, i) =>
          fs.writeFile(join(deepDir, `${namePrefix}f-${i}.md`), 'x')
        )
      )
      const extCtx = await resolveExt()
      const scan1 = await scanSkills(extCtx, 'link')
      expect(scan1.files).toHaveLength(500)
      const mf1: BridgeManifest = {}
      const w1: string[] = []
      await applyScannedPosixLinkDir(deepProfile, 'skills', scan1, mf1, extCtx, w1)
      expect(w1).toEqual([])
      await saveBridgeManifest(deepProfile, mf1)
      const mfPath = join(deepProfile, bridge.BRIDGE_MANIFEST_FILE)
      const st1 = await fs.stat(mfPath)
      expect(st1.size).toBeGreaterThan(1_048_576)
      const loaded1 = await loadBridgeManifest(deepProfile)
      expect(loaded1.status).toBe('ok')
      expect(Object.keys(loaded1.manifest)).toHaveLength(500)

      const beforeJson = JSON.stringify(loaded1.manifest)
      const w2: string[] = []
      await applyScannedPosixLinkDir(deepProfile, 'skills', scan1, loaded1.manifest, extCtx, w2)
      expect(w2).toEqual([])
      expect(JSON.stringify(loaded1.manifest)).toBe(beforeJson)
      const st2 = await fs.stat(mfPath)
      expect(st2.ino).toBe(st1.ino)
      expect(st2.mtimeMs).toBe(st1.mtimeMs)
    }

    // Pre-publish cap guard rejects unrecordable copy and symlink BEFORE creating files on disk
    const nearFull: BridgeManifest = {}
    const padKey = 'k'.repeat(2000)
    for (let i = 0; i < 2011; i += 1) {
      nearFull[`skills/${padKey}-${String(i).padStart(4, '0')}.md`] = 'a'.repeat(64)
    }
    const padLeft =
      BRIDGE_MANIFEST_MAX_BYTES - Buffer.byteLength(JSON.stringify(nearFull), 'utf8') - 180
    expect(padLeft).toBeGreaterThan(20)
    nearFull[`skills/${'p'.repeat(padLeft)}.md`] = 'a'.repeat(64)
    const remaining =
      BRIDGE_MANIFEST_MAX_BYTES - Buffer.byteLength(JSON.stringify(nearFull), 'utf8')
    expect(remaining).toBeGreaterThan(0)
    expect(remaining).toBeLessThan(200)
    expect(canSerializeManifestWithinCap(nearFull)).toBe(true)
    const overflowRel = `skills/${'z'.repeat(220)}.md`
    expect(canSerializeManifestWithinCap(nearFull, { [overflowRel]: 'a'.repeat(64) })).toBe(false)

    await expect(
      writeManagedCopy(profileDir, overflowRel, Buffer.from('nope'), 0o600, nearFull)
    ).rejects.toThrow(BridgeManifestError)
    await expectAbsent(join(profileDir, ...overflowRel.split('/')))
    expect(nearFull[overflowRel]).toBeUndefined()

    const overCap: BridgeManifest = { ...nearFull, [overflowRel]: 'a'.repeat(64) }
    await expect(saveBridgeManifest(profileDir, overCap)).rejects.toThrow(BridgeManifestError)

    if (process.platform !== 'win32') {
      const extOverflow = join(userGemini, 'skills', `${'z'.repeat(220)}.md`)
      await fs.mkdir(join(userGemini, 'skills'), { recursive: true })
      await fs.writeFile(extOverflow, 'link-nope')
      const [realPath, info] = await Promise.all([
        fs.realpath(extOverflow),
        fs.stat(extOverflow, { bigint: true })
      ])
      const wCap: string[] = []
      await applyScannedPosixLinkDir(
        profileDir,
        'skills',
        {
          status: 'ok',
          files: [
            { relPath: overflowRel, srcPath: extOverflow, realPath, dev: info.dev, ino: info.ino }
          ],
          skipped: new Set(),
          rejected: new Set(),
          complete: true,
          warnings: []
        },
        nearFull,
        await resolveExt(),
        wCap
      )
      expect(wCap.some((w) => w.includes('size limit'))).toBe(true)
      await expectAbsent(join(profileDir, ...overflowRel.split('/')))
      expect(nearFull[overflowRel]).toBeUndefined()
    }
  })

  it('distinguishes ENOENT from corrupt/non-regular manifests and protects Windows copy refresh from ENOSPC pruning', async () => {
    const { profileDir, userGemini, resolveExt } = await makeFixtures('win32')
    expect((await loadBridgeManifest(profileDir)).status).toBe('absent')

    const mfPath = join(profileDir, bridge.BRIDGE_MANIFEST_FILE)
    await fs.writeFile(mfPath, '{corrupt')
    expect((await loadBridgeManifest(profileDir)).status).toBe('unreadable')
    await fs.rm(mfPath)

    // Write initial managed Windows mirror
    await fs.mkdir(join(userGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(userGemini, 'skills', 'demo.md'), 'v1')
    await fs.writeFile(join(userGemini, 'skills', 'other.md'), 'keep')
    const extCtx = await resolveExt()
    const manifest: BridgeManifest = {}
    const scan1 = await scanSkills(extCtx, 'copy')
    await applyScannedMirrorDir(profileDir, 'skills', scan1, manifest, extCtx)
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v1')
    const v1Hash = manifest['skills/demo.md']
    expect(v1Hash).toBeDefined()

    // Update external demo.md -> v2; fail writeDurableFile once with ENOSPC while reads & deletes work
    await fs.writeFile(join(userGemini, 'skills', 'demo.md'), 'v2')
    const scan2 = await scanSkills(extCtx, 'copy')
    expect(scan2.complete).toBe(true)
    const origWrite = paths.writeDurableFile
    vi.spyOn(paths, 'writeDurableFile').mockImplementation((target, data, mode) =>
      target.endsWith('demo.md')
        ? Promise.reject(makeErrno('ENOSPC', 'No space left on device'))
        : origWrite(target, data, mode)
    )
    const warnings: string[] = []
    await applyScannedMirrorDir(profileDir, 'skills', scan2, manifest, extCtx, warnings)
    expect(warnings.some((w) => w.includes('No space left'))).toBe(true)
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v1')
    expect(manifest['skills/demo.md']).toBe(v1Hash)
    expect(await readUtf8(join(profileDir, 'skills', 'other.md'))).toBe('keep')

    // Subsequent retry without ENOSPC converges cleanly
    vi.restoreAllMocks()
    await applyScannedMirrorDir(profileDir, 'skills', scan2, manifest, extCtx)
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v2')
    expect(manifest['skills/demo.md']).not.toBe(v1Hash)
  })

  it('never chmods hard-linked destinations in place and restores read-only mode on failed refresh or removal', async () => {
    const { root, profileDir, resolveExt } = await makeFixtures()
    const extCtx = await resolveExt()
    const manifest: BridgeManifest = {}
    const hooksRel = 'config/hooks.json'
    const hooksPath = join(profileDir, 'config', 'hooks.json')
    const roMode = process.platform === 'win32' ? 0o444 : 0o400

    await writeManagedCopy(profileDir, hooksRel, Buffer.from('{"v":1}'), roMode, manifest, {
      extCtx
    })
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)

    // Hard-linked profile hooks pointing to external 0600 file: external file MUST keep 0600!
    if (process.platform !== 'win32') {
      const extHooks = join(root, 'external-hooks.json')
      await fs.writeFile(extHooks, '{"v":1}', { mode: 0o600 })
      await fs.chmod(extHooks, 0o600)
      await fs.rm(hooksPath)
      await fs.link(extHooks, hooksPath)
      expect((await fs.lstat(hooksPath)).nlink).toBe(2)

      await writeManagedCopy(profileDir, hooksRel, Buffer.from('{"v":1}'), 0o400, manifest, {
        extCtx
      })
      const [extStat, profStat] = await Promise.all([fs.lstat(extHooks), fs.lstat(hooksPath)])
      expect(extStat.mode & 0o777).toBe(0o600)
      expect(profStat.mode & 0o777).toBe(0o400)
      expect(profStat.nlink).toBe(1)
      expect(profStat.ino).not.toBe(extStat.ino)

      // Hard-linked read-only file removal must not chmod shared inode to 0600
      const extRo = join(root, 'external-ro.json')
      await fs.writeFile(extRo, '{"v":1}', { mode: 0o400 })
      await fs.chmod(extRo, 0o400)
      await fs.rm(hooksPath)
      await fs.link(extRo, hooksPath)
      await removeOwnedCopyIfUnmodified(profileDir, hooksRel, manifest, { extCtx })
      await expectAbsent(hooksPath)
      expect((await fs.lstat(extRo)).mode & 0o777).toBe(0o400)

      // Re-create single-link read-only copy for failure-restore assertions
      await writeManagedCopy(profileDir, hooksRel, Buffer.from('{"v":1}'), 0o444, manifest, {
        extCtx
      })
    }

    // Failed refresh on read-only single-link file restores read-only mode
    vi.spyOn(paths, 'writeDurableFile').mockRejectedValueOnce(makeErrno('ENOSPC'))
    await expect(
      writeManagedCopy(profileDir, hooksRel, Buffer.from('{"v":2}'), 0o444, manifest, { extCtx })
    ).rejects.toThrow(/ENOSPC/)
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    expect(await readUtf8(hooksPath)).toBe('{"v":1}')

    // Failed removal on read-only single-link file restores read-only mode and retains key
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(makeErrno('EBUSY'))
    await expect(
      removeOwnedCopyIfUnmodified(profileDir, hooksRel, manifest, { extCtx })
    ).rejects.toThrow(/EBUSY/)
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    expect(manifest[hooksRel]).toBeDefined()

    // Clean removal works once error clears
    vi.restoreAllMocks()
    await removeOwnedCopyIfUnmodified(profileDir, hooksRel, manifest, { extCtx })
    await expectAbsent(hooksPath)
    expect(manifest[hooksRel]).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'treats copy-link detachment failure as fatal and retains manifest keys on transient readlink errors',
    async () => {
      const { profileDir, userGemini, resolveExt } = await makeFixtures('linux')
      await fs.mkdir(join(userGemini, 'config'), { recursive: true })
      await fs.mkdir(join(userGemini, 'skills', 's1'), { recursive: true })
      await fs.writeFile(join(userGemini, 'config', 'hooks.json'), '{"v":1}')
      await fs.writeFile(join(userGemini, 'skills', 's1', 'a.md'), 'a')
      await fs.writeFile(join(userGemini, 'skills', 's1', 'b.md'), 'b')
      const extCtx = await resolveExt()

      // Non-writable searchable config dir: unlink of hooks symlink fails with EACCES -> MUST throw AntigravityProfilePathError
      const cfgDir = join(profileDir, 'config')
      await fs.mkdir(cfgDir, { recursive: true })
      const hooksLink = join(cfgDir, 'hooks.json')
      await fs.symlink(join(userGemini, 'config', 'hooks.json'), hooksLink)
      const manifest: BridgeManifest = { 'config/hooks.json': 'symlink' }
      await fs.chmod(cfgDir, 0o500)
      try {
        await expect(
          writeManagedCopy(
            profileDir,
            'config/hooks.json',
            Buffer.from('{"v":1}'),
            0o400,
            manifest,
            {
              extCtx
            }
          )
        ).rejects.toThrow(paths.AntigravityProfilePathError)
        await expect(
          removeOwnedCopyIfUnmodified(profileDir, 'config/hooks.json', manifest, { extCtx })
        ).rejects.toThrow(paths.AntigravityProfilePathError)
        expect(await isSym(hooksLink)).toBe(true)
        expect(manifest['config/hooks.json']).toBe('symlink')
      } finally {
        await fs.chmod(cfgDir, 0o700)
      }

      // Transient readlink error (EIO) during stale POSIX link cleanup MUST retain manifest key for retry
      const skillLink = join(profileDir, 'skills', 's1', 'a.md')
      await fs.mkdir(join(profileDir, 'skills', 's1'), { recursive: true })
      await fs.symlink(join(userGemini, 'skills', 's1', 'a.md'), skillLink)
      const posixMf: BridgeManifest = { 'skills/s1/a.md': 'symlink' }
      vi.spyOn(fs, 'readlink').mockRejectedValueOnce(makeErrno('EIO', 'transient readlink'))
      const warnings: string[] = []
      await applyScannedPosixLinkDir(profileDir, 'skills', emptyScan(), posixMf, extCtx, warnings)
      expect(warnings.some((w) => w.includes('transient readlink'))).toBe(true)
      expect(posixMf['skills/s1/a.md']).toBe('symlink')
      expect(await isSym(skillLink)).toBe(true)

      // Retry without EIO detaches cleanly and prunes empty managed dirs
      vi.restoreAllMocks()
      await applyScannedPosixLinkDir(profileDir, 'skills', emptyScan(), posixMf, extCtx)
      await expectAbsent(skillLink)
      await expectAbsent(join(profileDir, 'skills', 's1'))
      expect(posixMf['skills/s1/a.md']).toBeUndefined()
    }
  )

  it('converges directory-to-file transitions cleanly while preserving directories containing private files', async () => {
    const { profileDir, userGemini, resolveExt } = await makeFixtures('win32')
    await fs.mkdir(join(userGemini, 'skills', 'demo'), { recursive: true })
    await fs.mkdir(join(userGemini, 'skills', 'guarded'), { recursive: true })
    await fs.writeFile(join(userGemini, 'skills', 'demo', 'one.md'), 'child-1')
    await fs.writeFile(join(userGemini, 'skills', 'guarded', 'one.md'), 'child-2')
    const extCtx = await resolveExt()
    const winMf: BridgeManifest = {}
    await applyScannedMirrorDir(
      profileDir,
      'skills',
      await scanSkills(extCtx, 'copy'),
      winMf,
      extCtx
    )
    expect(await fs.readFile(join(profileDir, 'skills', 'demo', 'one.md'), 'utf8')).toBe('child-1')
    await fs.writeFile(join(profileDir, 'skills', 'guarded', 'private.md'), 'keep-me')

    // Replace external skills/demo and skills/guarded directories with regular files
    await fs.rm(join(userGemini, 'skills', 'demo'), { recursive: true, force: true })
    await fs.rm(join(userGemini, 'skills', 'guarded'), { recursive: true, force: true })
    await fs.writeFile(join(userGemini, 'skills', 'demo'), 'now-a-file')
    await fs.writeFile(join(userGemini, 'skills', 'guarded'), 'blocked-by-private')

    const scan2 = await scanSkills(extCtx, 'copy')
    await expect(applyScannedMirrorDir(profileDir, 'skills', scan2, winMf, extCtx)).rejects.toThrow(
      paths.AntigravityProfilePathError
    )
    // Purely managed dir converged cleanly on first pass; private child dir stayed intact!
    expect(await readUtf8(join(profileDir, 'skills', 'demo'))).toBe('now-a-file')
    expect(winMf['skills/demo/one.md']).toBeUndefined()
    expect(winMf['skills/demo']).toBeDefined()
    expect(await readUtf8(join(profileDir, 'skills', 'guarded', 'private.md'))).toBe('keep-me')
    await expectAbsent(join(profileDir, 'skills', 'guarded', 'one.md'))

    if (process.platform !== 'win32') {
      const pDir = await makeTemp()
      const posixExt: ExternalBridgeContext = { ...extCtx, platform: 'linux' }
      const posixMf: BridgeManifest = {}
      await fs.rm(join(userGemini, 'skills', 'demo'))
      await fs.mkdir(join(userGemini, 'skills', 'demo'), { recursive: true })
      await fs.writeFile(join(userGemini, 'skills', 'demo', 'one.md'), 'posix-child')
      await applyScannedPosixLinkDir(
        pDir,
        'skills',
        await scanSkills(posixExt, 'link'),
        posixMf,
        posixExt
      )
      expect(await isSym(join(pDir, 'skills', 'demo', 'one.md'))).toBe(true)

      await fs.rm(join(userGemini, 'skills', 'demo'), { recursive: true, force: true })
      await fs.writeFile(join(userGemini, 'skills', 'demo'), 'posix-now-file')
      await applyScannedPosixLinkDir(
        pDir,
        'skills',
        await scanSkills(posixExt, 'link'),
        posixMf,
        posixExt
      )
      expect(await isSym(join(pDir, 'skills', 'demo'))).toBe(true)
      expect(await readUtf8(join(pDir, 'skills', 'demo'))).toBe('posix-now-file')
      expect(posixMf['skills/demo/one.md']).toBeUndefined()
      expect(posixMf['skills/demo']).toBe('symlink')
    }
  })

  it('handles case-only rename vs distinct case-sensitive siblings using runtime volume detection', async () => {
    const { root, profileDir, userGemini, resolveExt } = await makeFixtures('win32')
    const caseInsensitive = await isCaseInsensitiveDir(root)
    await fs.mkdir(join(userGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(userGemini, 'skills', 'Demo.md'), 'v1')
    if (!caseInsensitive) {
      await fs.writeFile(join(userGemini, 'skills', 'Upper.md'), 'upper-distinct')
      await fs.writeFile(join(userGemini, 'skills', 'upper.md'), 'lower-distinct')
    }
    const extCtx = await resolveExt()
    const winMf: BridgeManifest = {}
    await applyScannedMirrorDir(
      profileDir,
      'skills',
      await scanSkills(extCtx, 'copy'),
      winMf,
      extCtx
    )

    if (caseInsensitive) {
      await fs.rename(join(userGemini, 'skills', 'Demo.md'), join(userGemini, 'skills', 'demo.md'))
      await fs.writeFile(join(userGemini, 'skills', 'demo.md'), 'v2')
    } else {
      await fs.link(join(profileDir, 'skills', 'Demo.md'), join(profileDir, 'skills', 'demo.md'))
      await fs.rm(join(userGemini, 'skills', 'Demo.md'))
      await fs.writeFile(join(userGemini, 'skills', 'demo.md'), 'v2')
      await fs.rm(join(userGemini, 'skills', 'Upper.md'))
    }
    await applyScannedMirrorDir(
      profileDir,
      'skills',
      await scanSkills(extCtx, 'copy'),
      winMf,
      extCtx
    )
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v2')
    expect(winMf['skills/Demo.md']).toBeUndefined()
    expect(winMf['skills/demo.md']).toBeDefined()
    if (!caseInsensitive) {
      await expectAbsent(join(profileDir, 'skills', 'Upper.md'))
      expect(await readUtf8(join(profileDir, 'skills', 'upper.md'))).toBe('lower-distinct')
    }

    // Traversal keys in manifest never escape relRoot
    const outsideSecret = join(profileDir, 'secret.txt')
    await fs.writeFile(outsideSecret, 'untouched')
    await applyScannedMirrorDir(profileDir, 'skills', emptyScan(), {
      'skills/../secret.txt': sha256('untouched')
    })
    expect(await readUtf8(outsideSecret)).toBe('untouched')
  })

  it.skipIf(process.platform === 'win32')(
    'scales POSIX rejection cleanup O(M * depth) at N=50 vs N=500 and revalidates unseen links on incomplete scans',
    async () => {
      const measure = async (n: number) => {
        const { profileDir, userGemini, resolveExt } = await makeFixtures('linux')
        for (const d of ['bad', 'bad2']) {
          await fs.mkdir(join(profileDir, 'skills', d), { recursive: true })
          await fs.mkdir(join(userGemini, 'skills', d), { recursive: true })
        }
        const manifest: BridgeManifest = {}
        const files: ScannedMirrorEntry[] = []
        const rejected = new CountingSet<string>(['skills/bad'])
        const entryOf = async (relPath: string, srcPath: string): Promise<ScannedMirrorEntry> => {
          const [realPath, info] = await Promise.all([
            fs.realpath(srcPath),
            fs.stat(srcPath, { bigint: true })
          ])
          return { relPath, srcPath, realPath, dev: info.dev, ino: info.ino }
        }

        const [badSrc, sibSrc] = [
          join(userGemini, 'skills', 'bad', 'a.md'),
          join(userGemini, 'skills', 'bad2', 'a.md')
        ]
        await fs.writeFile(badSrc, 'bad')
        await fs.writeFile(sibSrc, 'good')
        await fs.symlink(badSrc, join(profileDir, 'skills', 'bad', 'a.md'))
        await fs.symlink(sibSrc, join(profileDir, 'skills', 'bad2', 'a.md'))
        manifest['skills/bad/a.md'] = 'symlink'
        manifest['skills/bad2/a.md'] = 'symlink'
        files.push(await entryOf('skills/bad2/a.md', sibSrc))

        for (let i = 0; i < n; i += 1) {
          const rel = `skills/g${i}.md`
          const src = join(userGemini, 'skills', `g${i}.md`)
          await fs.writeFile(src, `ok-${i}`)
          await fs.symlink(src, join(profileDir, 'skills', `g${i}.md`))
          manifest[rel] = 'symlink'
          files.push(await entryOf(rel, src))
          rejected.add(`skills/b${i}`)
        }
        await applyScannedPosixLinkDir(
          profileDir,
          'skills',
          { status: 'ok', files, skipped: new Set(), rejected, complete: false, warnings: [] },
          manifest,
          await resolveExt()
        )
        await expectAbsent(join(profileDir, 'skills', 'bad', 'a.md'))
        expect(await isSym(join(profileDir, 'skills', 'bad2', 'a.md'))).toBe(true)
        expect(manifest['skills/bad/a.md']).toBeUndefined()
        expect(manifest['skills/bad2/a.md']).toBe('symlink')
        return rejected.hasCalls
      }

      const calls50 = await measure(50)
      const calls500 = await measure(500)
      expect(calls50).toBeGreaterThan(0)
      expect(calls500).toBeLessThanOrEqual(calls50 * 12)

      // Incomplete walk live-revalidates unseen links and detaches credential targets
      const { profileDir, userGemini, resolveExt } = await makeFixtures('linux')
      const extApp = join(userGemini, 'antigravity-cli')
      await fs.mkdir(join(userGemini, 'skills', 'demo'), { recursive: true })
      await fs.mkdir(extApp, { recursive: true })
      await fs.writeFile(join(extApp, 'antigravity-oauth-token'), credential('tok'), {
        mode: 0o600
      })
      await fs.writeFile(join(userGemini, 'skills', 'demo', 'keep.md'), 'keep')
      await fs.writeFile(join(userGemini, 'skills', 'demo', 'evil.md'), 'v1')
      const extCtx = await resolveExt()
      const mf: BridgeManifest = {}
      await applyScannedPosixLinkDir(
        profileDir,
        'skills',
        await scanSkills(extCtx, 'link'),
        mf,
        extCtx
      )
      await fs.rm(join(userGemini, 'skills', 'demo', 'evil.md'))
      await fs.symlink(
        join(extApp, 'antigravity-oauth-token'),
        join(userGemini, 'skills', 'demo', 'evil.md')
      )
      const warnings: string[] = []
      await applyScannedPosixLinkDir(
        profileDir,
        'skills',
        emptyScan('ok', false),
        mf,
        await resolveExt(),
        warnings
      )
      await expectAbsent(join(profileDir, 'skills', 'demo', 'evil.md'))
      expect(await isSym(join(profileDir, 'skills', 'demo', 'keep.md'))).toBe(true)
      expect(warnings.length).toBeGreaterThan(0)
    }
  )

  it('preserves matched case-alias ownership when durable write fails with ENOSPC and converges on retry', async () => {
    const { root, profileDir, userGemini, resolveExt } = await makeFixtures('win32')
    const caseInsensitive = await isCaseInsensitiveDir(root)
    await fs.mkdir(join(userGemini, 'skills'), { recursive: true })
    await fs.writeFile(join(userGemini, 'skills', 'Demo.md'), 'v1')
    const extCtx = await resolveExt()
    const winMf: BridgeManifest = {}
    await applyScannedMirrorDir(
      profileDir,
      'skills',
      await scanSkills(extCtx, 'copy'),
      winMf,
      extCtx
    )
    const v1Hash = winMf['skills/Demo.md']
    expect(v1Hash).toBeDefined()

    if (caseInsensitive) {
      await fs.rename(join(userGemini, 'skills', 'Demo.md'), join(userGemini, 'skills', 'demo.md'))
    } else {
      await fs.link(join(profileDir, 'skills', 'Demo.md'), join(profileDir, 'skills', 'demo.md'))
      await fs.rm(join(userGemini, 'skills', 'Demo.md'))
    }
    await fs.writeFile(join(userGemini, 'skills', 'demo.md'), 'v2')
    const scan2 = await scanSkills(extCtx, 'copy')
    expect(scan2.complete).toBe(true)

    const origWrite = paths.writeDurableFile
    vi.spyOn(paths, 'writeDurableFile').mockImplementation((target, data, mode) =>
      target.endsWith('demo.md')
        ? Promise.reject(makeErrno('ENOSPC', 'No space left on device'))
        : origWrite(target, data, mode)
    )
    const warnings: string[] = []
    await applyScannedMirrorDir(profileDir, 'skills', scan2, winMf, extCtx, warnings)
    expect(warnings.some((w) => w.includes('No space left'))).toBe(true)
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v1')
    expect(winMf['skills/Demo.md']).toBe(v1Hash)
    expect(winMf['skills/demo.md']).toBeUndefined()

    vi.restoreAllMocks()
    await applyScannedMirrorDir(profileDir, 'skills', scan2, winMf, extCtx)
    expect(await readUtf8(join(profileDir, 'skills', 'demo.md'))).toBe('v2')
    expect(winMf['skills/Demo.md']).toBeUndefined()
    expect(winMf['skills/demo.md']).toBe(sha256('v2'))
  })

  it('cleans empty managed dirs after missing children or transient rmdir errors while preserving private/unrelated dirs', async () => {
    const { profileDir, userGemini, resolveExt } = await makeFixtures('win32')
    const [pSkills, gSkills] = [join(profileDir, 'skills'), join(userGemini, 'skills')]
    for (const d of ['demo', 'retry', 'guarded']) {
      await fs.mkdir(join(gSkills, d), { recursive: true })
      await fs.writeFile(join(gSkills, d, 'one.md'), `child-${d}`)
    }
    const extCtx = await resolveExt()
    const winMf: BridgeManifest = {}
    const syncWin = (w?: string[]) =>
      scanSkills(extCtx, 'copy').then((s) =>
        applyScannedMirrorDir(profileDir, 'skills', s, winMf, extCtx, w)
      )
    await syncWin()

    await fs.rm(join(pSkills, 'demo', 'one.md'))
    await fs.rm(join(pSkills, 'guarded', 'one.md'))
    await fs.writeFile(join(pSkills, 'guarded', 'private.md'), 'keep')
    await fs.mkdir(join(pSkills, 'unrelated'), { recursive: true })
    for (const d of ['demo', 'retry']) {
      await fs.rm(join(gSkills, d), { recursive: true, force: true })
      await fs.writeFile(join(gSkills, d), `file-${d}`)
    }

    const origRmdir = fs.rmdir
    vi.spyOn(fs, 'rmdir').mockImplementation((p, ...rest) =>
      String(p).endsWith('retry')
        ? Promise.reject(makeErrno('EBUSY', 'dir busy'))
        : origRmdir(p, ...rest)
    )
    const warnings: string[] = []
    await syncWin(warnings)
    expect(await readUtf8(join(pSkills, 'demo'))).toBe('file-demo')
    expect(winMf['skills/demo/one.md']).toBeUndefined()
    expect(winMf['skills/demo']).toBeDefined()
    expect(warnings.some((w) => w.includes('dir busy'))).toBe(true)
    expect(winMf['skills/retry/one.md']).toBeDefined()

    vi.restoreAllMocks()
    await fs.rm(join(gSkills, 'guarded'), { recursive: true, force: true })
    await fs.writeFile(join(gSkills, 'guarded'), 'blocked-private')
    await fs.writeFile(join(gSkills, 'unrelated'), 'blocked-unrelated')
    await expect(syncWin()).rejects.toThrow(paths.AntigravityProfilePathError)
    expect(await readUtf8(join(pSkills, 'retry'))).toBe('file-retry')
    expect(winMf['skills/retry/one.md']).toBeUndefined()
    expect(winMf['skills/retry']).toBeDefined()
    expect(await readUtf8(join(pSkills, 'guarded', 'private.md'))).toBe('keep')
    expect(await isDir(join(pSkills, 'unrelated'))).toBe(true)

    if (process.platform !== 'win32') {
      const { profileDir: pDir, userGemini: pGem, resolveExt: pRes } = await makeFixtures('linux')
      const [pp, pg] = [join(pDir, 'skills'), join(pGem, 'skills')]
      for (const d of ['demo', 'retry']) {
        await fs.mkdir(join(pg, d), { recursive: true })
        await fs.writeFile(join(pg, d, 'one.md'), `p-${d}`)
      }
      const pExt = await pRes()
      const pMf: BridgeManifest = {}
      const syncPosix = (w?: string[]) =>
        scanSkills(pExt, 'link').then((s) =>
          applyScannedPosixLinkDir(pDir, 'skills', s, pMf, pExt, w)
        )
      await syncPosix()
      await fs.rm(join(pp, 'demo', 'one.md'))
      await fs.mkdir(join(pp, 'unrelated'), { recursive: true })
      for (const d of ['demo', 'retry']) {
        await fs.rm(join(pg, d), { recursive: true, force: true })
        await fs.writeFile(join(pg, d), `posix-${d}`)
      }
      await fs.writeFile(join(pg, 'unrelated'), 'posix-unrelated')
      vi.spyOn(fs, 'rmdir').mockImplementation((p, ...rest) =>
        String(p).endsWith('retry')
          ? Promise.reject(makeErrno('EACCES', 'dir locked'))
          : origRmdir(p, ...rest)
      )
      const pWarn: string[] = []
      await syncPosix(pWarn)
      expect(await isSym(join(pp, 'demo'))).toBe(true)
      expect(pMf['skills/demo/one.md']).toBeUndefined()
      expect(pMf['skills/demo']).toBe('symlink')
      expect(pWarn.some((w) => w.includes('dir locked'))).toBe(true)
      expect(pMf['skills/retry/one.md']).toBe('symlink')
      expect(await isDir(join(pp, 'unrelated'))).toBe(true)

      vi.restoreAllMocks()
      await syncPosix()
      expect(await isSym(join(pp, 'retry'))).toBe(true)
      expect(pMf['skills/retry/one.md']).toBeUndefined()
      expect(pMf['skills/retry']).toBe('symlink')
      expect(await isDir(join(pp, 'unrelated'))).toBe(true)
    }
  })

  it('tracks published bytes when post-write chmod(0o444) fails so retry applies read-only and later updates', async () => {
    const { profileDir, resolveExt } = await makeFixtures('win32')
    const extCtx = await resolveExt()
    const manifest: BridgeManifest = {}
    const [hooksRel, hooksPath] = ['config/hooks.json', join(profileDir, 'config', 'hooks.json')]
    const put = (rel: string, body: string) =>
      writeManagedCopy(profileDir, rel, Buffer.from(body), 0o444, manifest, { extCtx })

    await put(hooksRel, '{"v":1}')
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)

    const [origWrite, origChmod] = [paths.writeDurableFile, fs.chmod]
    vi.spyOn(paths, 'writeDurableFile').mockImplementation((t, d) => origWrite(t, d, 0o600))
    vi.spyOn(fs, 'chmod').mockImplementation((p, m) =>
      m === 0o444 ? Promise.reject(makeErrno('EACCES', 'chmod denied')) : origChmod(p, m)
    )
    await expect(put(hooksRel, '{"v":2}')).rejects.toThrow(/chmod denied/)
    expect(await readUtf8(hooksPath)).toBe('{"v":2}')
    expect(manifest[hooksRel]).toBe(sha256('{"v":2}'))

    await expect(put('config/fresh.json', '{"n":1}')).rejects.toThrow(/chmod denied/)
    expect(manifest['config/fresh.json']).toBe(sha256('{"n":1}'))

    vi.restoreAllMocks()
    await put(hooksRel, '{"v":2}')
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    await put(hooksRel, '{"v":3}')
    expect(await readUtf8(hooksPath)).toBe('{"v":3}')
    expect((await fs.lstat(hooksPath)).mode & 0o222).toBe(0)
    expect(manifest[hooksRel]).toBe(sha256('{"v":3}'))
  })
})
