import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as openDirectoryModule from '../../../shared/open-directory'
import { credential } from '../native-account-test-fixtures'
import {
  ensureHistoryDirLink,
  ensurePosixFileLink,
  readExternalSourceFile,
  resolveExternalGeminiRoot,
  validateExternalSource,
  validateExternalTarget,
  type ExternalGeminiRoot,
  type HistoryLinkOptions
} from './antigravity-profile-bridge'
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'
import { scanMirrorDirBounded, type MirrorBudget } from './antigravity-profile-scan'

const { chmod, link, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } =
  fsPromises
const dirs: string[] = []
const makeTemp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-bridge-scan-'))
  dirs.push(dir)
  return dir
}
const emptyBudget = (): MirrorBudget => ({
  files: 0,
  bytes: 0,
  visitedDirs: 0,
  visitedEntries: 0,
  exhausted: false
})
const expectAbsent = (p: string) => expect(lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const linkPosix = (
  profileDir: string,
  name: string,
  sourcePath: string,
  geminiRoot: ExternalGeminiRoot,
  opts?: HistoryLinkOptions
) =>
  ensurePosixFileLink({
    profileDir,
    targetPath: join(profileDir, name),
    sourcePath,
    geminiRoot,
    platform: 'linux',
    ...opts
  })

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-bridge and scan', () => {
  it.skipIf(process.platform === 'win32')(
    'excludes credential recovery stages, displaced tokens, sqlite journals, logical paths, and credential hard links while allowing normal hard links',
    async () => {
      const root = await makeTemp()
      const extGemini = join(root, 'home', '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      const stageDir = join(extApp, '.orca-credential-switch')
      const skillsDir = join(extGemini, 'skills')
      await mkdir(stageDir, { recursive: true })
      await mkdir(skillsDir, { recursive: true })
      await mkdir(join(extGemini, 'config'), { recursive: true })

      const tokenPath = join(extApp, 'antigravity-oauth-token')
      const tokenV2Path = join(extApp, 'antigravity-oauth-token.v2')
      const heldPath = join(stageDir, 'antigravity-oauth-token.0123456789abcdef.held')
      const displacedPath = join(extApp, '.antigravity-oauth-token.displaced.abc123')
      await writeFile(tokenPath, credential('live-token'), { mode: 0o600 })
      await writeFile(tokenV2Path, credential('v2-token'), { mode: 0o600 })
      await writeFile(heldPath, credential('held-token'), { mode: 0o600 })
      await writeFile(displacedPath, credential('wsl-token'), { mode: 0o600 })

      await writeFile(join(skillsDir, 'ok.md'), 'normal-skill')
      await writeFile(join(skillsDir, 'state.sqlite-journal'), 'journal-bytes')
      await writeFile(join(skillsDir, 'store.db-journal'), 'db-journal')
      await writeFile(join(skillsDir, 'store.db-wal'), 'db-wal')
      await writeFile(join(skillsDir, 'store.db-shm'), 'db-shm')

      await symlink(heldPath, join(skillsDir, 'held-alias.md'))
      await symlink(displacedPath, join(skillsDir, 'wsl-alias.md'))
      await symlink(join(skillsDir, 'state.sqlite-journal'), join(skillsDir, 'journal-alias.md'))
      await symlink(join(skillsDir, 'ok.md'), join(stageDir, 'logical-bypass.md'))

      await link(tokenPath, join(extGemini, 'config', 'hooks.json'))
      await link(heldPath, join(skillsDir, 'hard-held.md'))
      await link(tokenV2Path, join(skillsDir, 'hard-v2.md'))
      await link(join(skillsDir, 'ok.md'), join(skillsDir, 'user-hardlink.md'))

      const geminiRoot = await resolveExternalGeminiRoot(extGemini)
      expect(geminiRoot.status).toBe('ok')

      expect(
        (await validateExternalSource(geminiRoot, join(stageDir, 'logical-bypass.md'), 'file'))
          .status
      ).toBe('rejected')
      expect(
        (await readExternalSourceFile(geminiRoot, join(extGemini, 'config', 'hooks.json'))).status
      ).toBe('rejected')

      const lateToken = join(extApp, 'antigravity-oauth-token-unified')
      await writeFile(lateToken, credential('late-token'), { mode: 0o600 })
      await link(lateToken, join(skillsDir, 'late-hard.md'))

      const scanned = await scanMirrorDirBounded(
        { geminiRoot, budget: emptyBudget(), platform: 'linux' },
        'skills',
        skillsDir,
        'copy'
      )
      expect(scanned.status).toBe('ok')
      expect(scanned.files.map((f) => f.relPath).sort()).toEqual([
        'skills/ok.md',
        'skills/user-hardlink.md'
      ])
      const blocked = [
        'skills/held-alias.md',
        'skills/wsl-alias.md',
        'skills/journal-alias.md',
        'skills/hard-held.md',
        'skills/hard-v2.md',
        'skills/late-hard.md'
      ]
      expect(blocked.every((p) => scanned.rejected.has(p))).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'revalidates live external targets at link publication and detaches unsafe managed links without touching referents',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const [extGemini, extApp, outsideDir] = [
        join(userHome, '.gemini'),
        join(userHome, '.gemini', 'antigravity-cli'),
        join(root, 'outside')
      ]
      await Promise.all([
        mkdir(join(extApp, 'brain'), { recursive: true }),
        mkdir(join(extApp, 'conversations'), { recursive: true }),
        mkdir(outsideDir, { recursive: true })
      ])
      await Promise.all([
        writeFile(join(extGemini, 'GEMINI.md'), '# rules'),
        writeFile(join(extGemini, 'other.md'), '# other'),
        writeFile(join(extApp, 'antigravity-oauth-token'), credential('secret'), { mode: 0o600 }),
        writeFile(join(outsideDir, 'secret.txt'), 'untouched')
      ])

      const geminiRoot = await resolveExternalGeminiRoot(extGemini)
      const p1 = await ensureAntigravityProfileDir(userDataDir, 'acct-1', { userHome })
      const p2 = await ensureAntigravityProfileDir(userDataDir, 'acct-2', { userHome })

      const extGeminiMd = join(extGemini, 'GEMINI.md')
      const extBrain = join(extApp, 'brain')
      const initialFile = await validateExternalSource(geminiRoot, extGeminiMd, 'file')
      const initialBrain = await validateExternalSource(geminiRoot, extBrain, 'dir')
      expect(initialFile.status).toBe('ok')
      expect(initialBrain.status).toBe('ok')
      if (initialFile.status !== 'ok' || initialBrain.status !== 'ok') {
        return
      }

      expect(
        (
          await linkPosix(p1.profileDir, 'GEMINI.md', extGeminiMd, geminiRoot, {
            expectedRealPath: initialFile.realPath
          })
        ).status
      ).toBe('linked')

      const histCtx1 = {
        dir: p1.profileDir,
        realProfile: await realpath(p1.profileDir),
        platform: 'linux' as const,
        geminiRoot
      }
      const histCtx2 = {
        dir: p2.profileDir,
        realProfile: await realpath(p2.profileDir),
        platform: 'linux' as const,
        geminiRoot
      }
      expect(
        (
          await ensureHistoryDirLink(
            histCtx1,
            join(p1.appDataDir, 'brain'),
            extBrain,
            initialBrain.realPath
          )
        ).status
      ).toBe('linked')

      // Swap external GEMINI.md to point outside ~/.gemini after initial scan.
      await rm(extGeminiMd)
      await symlink(join(outsideDir, 'secret.txt'), extGeminiMd)

      // Unseen-link target validator rejects retargeted profile link; fresh profile rejects without linking.
      expect(
        (await validateExternalTarget(geminiRoot, join(p1.profileDir, 'GEMINI.md'), 'file')).status
      ).toBe('rejected')
      expect(
        await linkPosix(p2.profileDir, 'GEMINI.md', extGeminiMd, geminiRoot, {
          expectedRealPath: initialFile.realPath
        })
      ).toMatchObject({ status: 'rejected', detached: false })
      await expectAbsent(join(p2.profileDir, 'GEMINI.md'))

      // Existing managed link on p1 detaches without touching outside referent.
      expect(
        await linkPosix(p1.profileDir, 'GEMINI.md', extGeminiMd, geminiRoot, {
          expectedRealPath: initialFile.realPath
        })
      ).toMatchObject({ status: 'rejected', detached: true })
      await expectAbsent(join(p1.profileDir, 'GEMINI.md'))
      expect(await readFile(join(outsideDir, 'secret.txt'), 'utf8')).toBe('untouched')

      // Swapping GEMINI.md to another file fails expectedRealPath; changing kind (file -> dir) rejects.
      await rm(extGeminiMd)
      await symlink(join(extGemini, 'other.md'), extGeminiMd)
      expect(
        await linkPosix(p2.profileDir, 'GEMINI.md', extGeminiMd, geminiRoot, {
          expectedRealPath: initialFile.realPath
        })
      ).toMatchObject({ status: 'rejected', detached: false })
      await rm(extGeminiMd)
      await mkdir(extGeminiMd)
      expect(await linkPosix(p2.profileDir, 'GEMINI.md', extGeminiMd, geminiRoot)).toMatchObject({
        status: 'rejected',
        detached: false
      })

      // History dir replaced with outside symlink rejects on p2 and detaches on p1.
      await rm(extBrain, { recursive: true, force: true })
      await symlink(outsideDir, extBrain, 'dir')
      expect(
        await ensureHistoryDirLink(
          histCtx2,
          join(p2.appDataDir, 'brain'),
          extBrain,
          initialBrain.realPath
        )
      ).toMatchObject({ status: 'rejected', detached: false })
      expect(
        await ensureHistoryDirLink(
          histCtx1,
          join(p1.appDataDir, 'brain'),
          extBrain,
          initialBrain.realPath
        )
      ).toMatchObject({ status: 'rejected', detached: true })
      await expectAbsent(join(p1.appDataDir, 'brain'))
      expect(await readFile(join(outsideDir, 'secret.txt'), 'utf8')).toBe('untouched')

      // Preserves nonempty private history dir and replaces empty private history dir.
      await mkdir(join(p1.appDataDir, 'conversations'), { recursive: true })
      await writeFile(join(p1.appDataDir, 'conversations', 'private.json'), '{}')
      expect(
        (
          await ensureHistoryDirLink(
            histCtx1,
            join(p1.appDataDir, 'conversations'),
            join(extApp, 'conversations')
          )
        ).status
      ).toBe('preserved')
      await mkdir(join(p2.appDataDir, 'conversations'), { recursive: true })
      expect(
        (
          await ensureHistoryDirLink(
            histCtx2,
            join(p2.appDataDir, 'conversations'),
            join(extApp, 'conversations')
          )
        ).status
      ).toBe('linked')

      // Preserves a personal symlink outside ~/.gemini when external source is absent or present.
      const extAgents = join(extGemini, 'AGENTS.md')
      await symlink(join(outsideDir, 'secret.txt'), join(p2.profileDir, 'AGENTS.md'))
      expect(await linkPosix(p2.profileDir, 'AGENTS.md', extAgents, geminiRoot)).toMatchObject({
        status: 'absent',
        detached: false
      })
      expect((await lstat(join(p2.profileDir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)

      await writeFile(extAgents, '# external agents')
      expect((await linkPosix(p2.profileDir, 'AGENTS.md', extAgents, geminiRoot)).status).toBe(
        'preserved'
      )
      expect(await readlink(join(p2.profileDir, 'AGENTS.md'))).toBe(join(outsideDir, 'secret.txt'))

      await rm(extBrain, { recursive: true, force: true })
      await mkdir(extBrain, { recursive: true })
      await rm(join(p2.appDataDir, 'brain'), { recursive: true, force: true })
      await symlink(outsideDir, join(p2.appDataDir, 'brain'), 'dir')
      expect(
        (await ensureHistoryDirLink(histCtx2, join(p2.appDataDir, 'brain'), extBrain)).status
      ).toBe('preserved')
      expect(await readlink(join(p2.appDataDir, 'brain'))).toBe(outsideDir)

      // Replacing a file or directory at the same path fails expectedIdentity (dev, ino) verification.
      const freshFile = await validateExternalSource(geminiRoot, extAgents, 'file')
      const freshBrain = await validateExternalSource(geminiRoot, extBrain, 'dir')
      if (freshFile.status !== 'ok' || freshBrain.status !== 'ok') {
        throw new Error('Expected valid external sources')
      }
      const nextAgents = join(extGemini, 'AGENTS.next.md')
      await writeFile(nextAgents, '# replaced at same path')
      await fsPromises.rename(nextAgents, extAgents)
      expect(
        await linkPosix(p1.profileDir, 'AGENTS.md', extAgents, geminiRoot, {
          expectedRealPath: freshFile.realPath,
          expectedIdentity: { dev: freshFile.info.dev, ino: freshFile.info.ino }
        })
      ).toMatchObject({ status: 'rejected', detached: false })
      await expectAbsent(join(p1.profileDir, 'AGENTS.md'))

      const nextBrain = join(extApp, 'brain.next')
      await mkdir(nextBrain, { recursive: true })
      await rm(extBrain, { recursive: true, force: true })
      await fsPromises.rename(nextBrain, extBrain)
      expect(
        await ensureHistoryDirLink(histCtx1, join(p1.appDataDir, 'brain'), extBrain, {
          expectedRealPath: freshBrain.realPath,
          expectedIdentity: { dev: freshBrain.info.dev, ino: freshBrain.info.ino }
        })
      ).toMatchObject({ status: 'rejected', detached: false })
      await expectAbsent(join(p1.appDataDir, 'brain'))

      // Redirecting a source as the symlink is published fails post-create verification and detaches it.
      const realSymlink = fsPromises.symlink
      vi.spyOn(fsPromises, 'symlink').mockImplementation(async (target, path, type) => {
        await realSymlink(target, path, type)
        if (String(path).endsWith('AGENTS.md')) {
          await rm(extAgents)
          await realSymlink(join(outsideDir, 'secret.txt'), extAgents)
        } else if (String(path).endsWith('brain')) {
          await rm(extBrain, { recursive: true, force: true })
          await realSymlink(outsideDir, extBrain, 'dir')
        }
      })
      expect(await linkPosix(p1.profileDir, 'AGENTS.md', extAgents, geminiRoot)).toMatchObject({
        status: 'rejected',
        detached: true
      })
      await expectAbsent(join(p1.profileDir, 'AGENTS.md'))
      expect(
        await ensureHistoryDirLink(histCtx1, join(p1.appDataDir, 'brain'), extBrain)
      ).toMatchObject({ status: 'rejected', detached: true })
      vi.restoreAllMocks()
      await expectAbsent(join(p1.appDataDir, 'brain'))
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'fails closed on multi-link files when credential stage enumeration is unreadable or truncated, without rescanning per file',
    async () => {
      const root = await makeTemp()
      const extGemini = join(root, 'home', '.gemini')
      const stageDir = join(extGemini, 'antigravity-cli', '.orca-credential-switch')
      const skillsDir = join(extGemini, 'skills')
      await mkdir(stageDir, { recursive: true })
      await mkdir(skillsDir, { recursive: true })

      const heldPath = join(stageDir, 'antigravity-oauth-token.deadbeef.held')
      await writeFile(heldPath, credential('secret-held'), { mode: 0o600 })
      await link(heldPath, join(skillsDir, 'hard-held.md'))
      await writeFile(join(skillsDir, 'ok.md'), 'normal')
      await link(join(skillsDir, 'ok.md'), join(skillsDir, 'normal-hard-1.md'))
      await link(join(skillsDir, 'ok.md'), join(skillsDir, 'normal-hard-2.md'))

      // Unreadable (execute-only) stage dir: lookup works, listing fails with EACCES -> reject multi-link.
      await chmod(stageDir, 0o111)
      try {
        const unreadableRoot = await resolveExternalGeminiRoot(extGemini)
        expect(
          (await validateExternalSource(unreadableRoot, join(skillsDir, 'hard-held.md'), 'file'))
            .status
        ).toBe('rejected')
        const scan = await scanMirrorDirBounded(
          { geminiRoot: unreadableRoot, budget: emptyBudget(), platform: 'linux' },
          'skills',
          skillsDir,
          'copy'
        )
        expect(scan.rejected.has('skills/hard-held.md')).toBe(true)
        expect(scan.files).toEqual([])
      } finally {
        await chmod(stageDir, 0o700)
      }

      // Truncated stage dir (>256 entries) rejects hard-linked alias while accepting single-link files.
      await writeFile(join(skillsDir, 'single.md'), 'solo')
      for (let i = 0; i < 260; i += 1) {
        await writeFile(join(stageDir, `e-${String(i).padStart(3, '0')}.tmp`), 'x')
      }
      let tailEntry = ''
      for await (const e of await fsPromises.opendir(stageDir)) {
        tailEntry = e.name
      }
      await link(join(stageDir, tailEntry), join(skillsDir, 'tail-hard.md'))
      const truncScan = await scanMirrorDirBounded(
        {
          geminiRoot: await resolveExternalGeminiRoot(extGemini),
          budget: emptyBudget(),
          platform: 'linux'
        },
        'skills',
        skillsDir,
        'copy'
      )
      expect(truncScan.rejected.has('skills/tail-hard.md')).toBe(true)
      expect(truncScan.files.map((f) => f.relPath)).toEqual(['skills/single.md'])

      // Clean stage dir: scanning multiple normal hard links does not rescan stageDir per file.
      await rm(stageDir, { recursive: true, force: true })
      await mkdir(stageDir, { recursive: true })
      await rm(join(skillsDir, 'hard-held.md'))
      await rm(join(skillsDir, 'tail-hard.md'))
      const cleanRoot = await resolveExternalGeminiRoot(extGemini)
      let stageOpens = 0
      const realOpenDir = openDirectoryModule.openDirectory
      vi.spyOn(openDirectoryModule, 'openDirectory').mockImplementation(async (p, opts) => {
        if (p === stageDir) {
          stageOpens += 1
        }
        return realOpenDir(p, opts)
      })
      const cleanScan = await scanMirrorDirBounded(
        { geminiRoot: cleanRoot, budget: emptyBudget(), platform: 'linux' },
        'skills',
        skillsDir,
        'copy'
      )
      vi.restoreAllMocks()
      expect(cleanScan.files.map((f) => f.relPath).sort()).toEqual([
        'skills/normal-hard-1.md',
        'skills/normal-hard-2.md',
        'skills/ok.md',
        'skills/single.md'
      ])
      expect(stageOpens).toBeLessThanOrEqual(1)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves sibling directory aliases regardless of order while breaking mutual symlink cycles',
    async () => {
      const root = await makeTemp()
      const extGemini = join(root, 'home', '.gemini')
      const skillsDir = join(extGemini, 'skills')
      await mkdir(join(skillsDir, 'real'), { recursive: true })
      await writeFile(join(skillsDir, 'real', 'a.md'), 'from-real')
      await symlink(join(skillsDir, 'real'), join(skillsDir, '00-alias'))

      await mkdir(join(skillsDir, 'cyc-a'), { recursive: true })
      await mkdir(join(skillsDir, 'cyc-b'), { recursive: true })
      await writeFile(join(skillsDir, 'cyc-a', 'fa.md'), 'a')
      await writeFile(join(skillsDir, 'cyc-b', 'fb.md'), 'b')
      await symlink(join(skillsDir, 'cyc-b'), join(skillsDir, 'cyc-a', 'to-b'))
      await symlink(join(skillsDir, 'cyc-a'), join(skillsDir, 'cyc-b', 'to-a'))

      const geminiRoot = await resolveExternalGeminiRoot(extGemini)
      const budget = emptyBudget()
      const scanned = await scanMirrorDirBounded(
        { geminiRoot, budget, platform: 'linux' },
        'skills',
        skillsDir,
        'link'
      )
      const rels = new Set(scanned.files.map((f) => f.relPath))
      expect(rels.has('skills/real/a.md')).toBe(true)
      expect(rels.has('skills/00-alias/a.md')).toBe(true)
      expect(rels.has('skills/cyc-a/fa.md')).toBe(true)
      expect(rels.has('skills/cyc-b/fb.md')).toBe(true)
      expect(budget.visitedDirs).toBeLessThanOrEqual(16)
      expect(scanned.complete).toBe(true)
    }
  )

  it('records broken symlinks during incomplete walks, marks mid-scan disappearances incomplete, charges growing reads conservatively, and rejects truncated reads', async () => {
    const root = await makeTemp()
    const extGemini = join(root, 'home', '.gemini')
    const geminiRoot = await (async () => {
      await mkdir(extGemini, { recursive: true })
      return resolveExternalGeminiRoot(extGemini)
    })()

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const brokenDir = join(extGemini, 'broken-walk')
      const unreadableSub = join(brokenDir, 'unreadable')
      await mkdir(unreadableSub, { recursive: true })
      await symlink(join(brokenDir, 'missing.md'), join(brokenDir, 'broken.md'))
      await writeFile(join(brokenDir, 'ok.md'), 'ok')
      await chmod(unreadableSub, 0o000)
      try {
        const brokenScan = await scanMirrorDirBounded(
          { geminiRoot, budget: emptyBudget(), platform: 'linux' },
          'broken-walk',
          brokenDir,
          'link'
        )
        expect(brokenScan.complete).toBe(false)
        expect(brokenScan.rejected.has('broken-walk/broken.md')).toBe(true)
        expect(brokenScan.files.map((f) => f.relPath)).toEqual(['broken-walk/ok.md'])
      } finally {
        await chmod(unreadableSub, 0o700)
      }
    }

    // Mid-scan disappearance: delete vanish.md right after openDirectory yields it.
    const raceDir = join(extGemini, 'race-dir')
    await mkdir(raceDir, { recursive: true })
    await writeFile(join(raceDir, 'vanish.md'), 'gone-soon')
    await writeFile(join(raceDir, 'stay.md'), 'still-here')
    const realOpenDir = openDirectoryModule.openDirectory
    vi.spyOn(openDirectoryModule, 'openDirectory').mockImplementation(async (p, opts) => {
      const handle = await realOpenDir(p, opts)
      const origRead = handle.read.bind(handle)
      handle.read = async () => {
        const entry = await origRead()
        if (entry?.name === 'vanish.md') {
          await rm(join(raceDir, 'vanish.md'), { force: true })
        }
        return entry
      }
      return handle
    })
    const raceScan = await scanMirrorDirBounded(
      { geminiRoot, budget: emptyBudget(), platform: process.platform },
      'race-dir',
      raceDir,
      'copy'
    )
    vi.restoreAllMocks()
    expect(raceScan.complete).toBe(false)
    expect(raceScan.skipped.has('race-dir/vanish.md')).toBe(true)
    expect(raceScan.files.map((f) => f.relPath)).toEqual(['race-dir/stay.md'])

    const realOpen = fsPromises.open
    const spyOpenFor = (
      names: string[],
      patch: (handle: fsPromises.FileHandle, pathStr: string) => void
    ) =>
      vi.spyOn(fsPromises, 'open').mockImplementation(async (p, flags, mode) => {
        const handle = await realOpen(p, flags, mode)
        if (names.some((n) => String(p).endsWith(n))) {
          patch(handle, String(p))
        }
        return handle
      })

    const wrapRead = (
      handle: fsPromises.FileHandle,
      hook: (next: () => Promise<{ bytesRead: number }>) => Promise<unknown>
    ) => {
      handle.read = new Proxy(handle.read, {
        apply: (target, thisArg, args) => hook(() => Reflect.apply(target, thisArg, args))
      })
    }

    // Mid-read growth: actual bytes returned by reads stay <= maxBytes across growing files.
    const growDir = join(extGemini, 'grow-dir')
    await mkdir(growDir, { recursive: true })
    const growNames = ['g1.md', 'g2.md', 'g3.md']
    await Promise.all(growNames.map((n) => writeFile(join(growDir, n), 'a'.repeat(16))))
    let growActualBytes = 0
    spyOpenFor(growNames, (handle, pathStr) => {
      let grew = false
      wrapRead(handle, async (next) => {
        if (!grew) {
          grew = true
          await fsPromises.appendFile(pathStr, 'b'.repeat(40))
        }
        const res = await next()
        growActualBytes += res.bytesRead
        return res
      })
    })
    const growBudget = emptyBudget()
    const growScan = await scanMirrorDirBounded(
      {
        geminiRoot,
        budget: growBudget,
        platform: 'win32',
        limits: { maxFileBytes: 32, maxBytes: 64 }
      },
      'grow-dir',
      growDir,
      'copy'
    )
    vi.restoreAllMocks()
    expect(growActualBytes).toBeLessThanOrEqual(64)
    expect(growBudget.bytes).toBe(64)
    expect(growBudget.exhausted).toBe(true)
    expect(growScan.complete).toBe(false)
    expect(growScan.files).toEqual([])
    const finalSizes = await Promise.all(
      growNames.map(async (n) => (await lstat(join(growDir, n))).size)
    )
    expect(finalSizes.filter((s) => s === 16)).toHaveLength(1)

    // Post-read fstat error charges consumed bytes and caps total bytes read <= maxBytes.
    const statErrDir = join(extGemini, 'stat-err-dir')
    await mkdir(statErrDir, { recursive: true })
    const statNames = ['s1.md', 's2.md', 's3.md']
    await Promise.all(statNames.map((n) => writeFile(join(statErrDir, n), 'z'.repeat(20))))
    let statErrBytes = 0
    spyOpenFor(statNames, (handle) => {
      wrapRead(handle, async (next) => {
        const res = await next()
        statErrBytes += res.bytesRead
        return res
      })
      let n = 0
      handle.stat = new Proxy(handle.stat, {
        apply: (target, thisArg, args) =>
          ++n === 2
            ? Promise.reject(Object.assign(new Error('post-read EIO'), { code: 'EIO' }))
            : Reflect.apply(target, thisArg, args)
      })
    })
    const statErrBudget = emptyBudget()
    const statErrScan = await scanMirrorDirBounded(
      {
        geminiRoot,
        budget: statErrBudget,
        platform: 'win32',
        limits: { maxFileBytes: 32, maxBytes: 48 }
      },
      'stat-err-dir',
      statErrDir,
      'copy'
    )
    vi.restoreAllMocks()
    expect(statErrBytes).toBeLessThanOrEqual(48)
    expect(statErrBudget.bytes).toBeGreaterThanOrEqual(statErrBytes)
    expect(statErrBudget.exhausted).toBe(true)
    expect(statErrScan.complete).toBe(false)
    expect(statErrScan.files).toEqual([])

    // Mid-read truncation + restore: stability check rejects empty/inconsistent read.
    const truncDir = join(extGemini, 'trunc-dir')
    await mkdir(truncDir, { recursive: true })
    const hooksPath = join(truncDir, 'hooks.json')
    await writeFile(hooksPath, '{"hooks":["ok"]}')
    spyOpenFor(['hooks.json'], (handle, pathStr) => {
      let truncated = false
      wrapRead(handle, async (next) => {
        if (!truncated) {
          truncated = true
          await fsPromises.truncate(pathStr, 0)
          const res = await next()
          await writeFile(pathStr, '{"hooks":["ok"]}')
          return res
        }
        return next()
      })
    })
    const directRead = await readExternalSourceFile(geminiRoot, hooksPath)
    expect(directRead.status).toBe('inconsistent')
    const truncScan = await scanMirrorDirBounded(
      { geminiRoot, budget: emptyBudget(), platform: 'win32' },
      'trunc-dir',
      truncDir,
      'copy'
    )
    vi.restoreAllMocks()
    expect(truncScan.complete).toBe(false)
    expect(truncScan.files).toEqual([])
    expect(truncScan.skipped.has('trunc-dir/hooks.json')).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'distinguishes root EACCES from ENOENT and preserves existing links on transient root errors',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      expect((await resolveExternalGeminiRoot(extGemini)).status).toBe('absent')

      await mkdir(extGemini, { recursive: true })
      await writeFile(join(extGemini, 'GEMINI.md'), '# keep')
      const okRoot = await resolveExternalGeminiRoot(extGemini)
      const p = await ensureAntigravityProfileDir(userDataDir, 'err-acct', { userHome })
      expect(
        (await linkPosix(p.profileDir, 'GEMINI.md', join(extGemini, 'GEMINI.md'), okRoot)).status
      ).toBe('linked')

      await chmod(userHome, 0o000)
      try {
        const errRoot = await resolveExternalGeminiRoot(extGemini)
        expect(errRoot.status).toBe('error')
        expect(
          (await linkPosix(p.profileDir, 'GEMINI.md', join(extGemini, 'GEMINI.md'), errRoot)).status
        ).toBe('error')
        expect((await lstat(join(p.profileDir, 'GEMINI.md'))).isSymbolicLink()).toBe(true)
      } finally {
        await chmod(userHome, 0o700)
      }
    }
  )
})
