import * as fsPromises from 'node:fs/promises'
import {
  appendFile,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { credential } from '../native-account-test-fixtures'
import {
  ensureHistoryDirLink,
  ensurePosixFileLink,
  readExternalSourceFile,
  resolveExternalGeminiRoot,
  validateExternalSource,
  validateExternalTarget
} from './antigravity-profile-bridge'
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'
import { scanMirrorDirBounded, type MirrorBudget } from './antigravity-profile-scan'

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
      for (const blocked of [
        'skills/held-alias.md',
        'skills/wsl-alias.md',
        'skills/journal-alias.md',
        'skills/hard-held.md',
        'skills/hard-v2.md',
        'skills/late-hard.md'
      ]) {
        expect(scanned.rejected.has(blocked)).toBe(true)
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'revalidates live external targets at link publication and detaches unsafe managed links without touching referents',
    async () => {
      const root = await makeTemp()
      const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
      const extGemini = join(userHome, '.gemini')
      const extApp = join(extGemini, 'antigravity-cli')
      const outsideDir = join(root, 'outside')
      await mkdir(join(extApp, 'brain'), { recursive: true })
      await mkdir(join(extApp, 'conversations'), { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await writeFile(join(extGemini, 'GEMINI.md'), '# rules')
      await writeFile(join(extGemini, 'other.md'), '# other')
      await writeFile(join(extApp, 'antigravity-oauth-token'), credential('secret'), {
        mode: 0o600
      })
      await writeFile(join(outsideDir, 'secret.txt'), 'untouched')

      const geminiRoot = await resolveExternalGeminiRoot(extGemini)
      const p1 = await ensureAntigravityProfileDir(userDataDir, 'acct-1', { userHome })
      const p2 = await ensureAntigravityProfileDir(userDataDir, 'acct-2', { userHome })

      const initialFile = await validateExternalSource(
        geminiRoot,
        join(extGemini, 'GEMINI.md'),
        'file'
      )
      const initialBrain = await validateExternalSource(geminiRoot, join(extApp, 'brain'), 'dir')
      expect(initialFile.status).toBe('ok')
      expect(initialBrain.status).toBe('ok')
      if (initialFile.status !== 'ok' || initialBrain.status !== 'ok') {
        return
      }

      const link1 = await ensurePosixFileLink({
        profileDir: p1.profileDir,
        targetPath: join(p1.profileDir, 'GEMINI.md'),
        sourcePath: join(extGemini, 'GEMINI.md'),
        geminiRoot,
        platform: 'linux',
        expectedRealPath: initialFile.realPath
      })
      expect(link1.status).toBe('linked')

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
            join(extApp, 'brain'),
            initialBrain.realPath
          )
        ).status
      ).toBe('linked')

      // Swap external GEMINI.md to point outside ~/.gemini after initial scan.
      await rm(join(extGemini, 'GEMINI.md'))
      await symlink(join(outsideDir, 'secret.txt'), join(extGemini, 'GEMINI.md'))

      // Unseen-link target validator must reject the retargeted profile link.
      expect(
        (await validateExternalTarget(geminiRoot, join(p1.profileDir, 'GEMINI.md'), 'file')).status
      ).toBe('rejected')

      // Reusing prior scan result on fresh profile must reject and never create link.
      const freshEscape = await ensurePosixFileLink({
        profileDir: p2.profileDir,
        targetPath: join(p2.profileDir, 'GEMINI.md'),
        sourcePath: join(extGemini, 'GEMINI.md'),
        geminiRoot,
        platform: 'linux',
        expectedRealPath: initialFile.realPath
      })
      expect(freshEscape).toMatchObject({ status: 'rejected', detached: false })
      await expectAbsent(join(p2.profileDir, 'GEMINI.md'))

      // Existing managed link on p1 must be detached without touching outside referent.
      const detachedEscape = await ensurePosixFileLink({
        profileDir: p1.profileDir,
        targetPath: join(p1.profileDir, 'GEMINI.md'),
        sourcePath: join(extGemini, 'GEMINI.md'),
        geminiRoot,
        platform: 'linux',
        expectedRealPath: initialFile.realPath
      })
      expect(detachedEscape).toMatchObject({ status: 'rejected', detached: true })
      await expectAbsent(join(p1.profileDir, 'GEMINI.md'))
      expect(await readFile(join(outsideDir, 'secret.txt'), 'utf8')).toBe('untouched')

      // Swapping GEMINI.md to another file inside ~/.gemini fails expectedRealPath identity check.
      await rm(join(extGemini, 'GEMINI.md'))
      await symlink(join(extGemini, 'other.md'), join(extGemini, 'GEMINI.md'))
      const swappedIdentity = await ensurePosixFileLink({
        profileDir: p2.profileDir,
        targetPath: join(p2.profileDir, 'GEMINI.md'),
        sourcePath: join(extGemini, 'GEMINI.md'),
        geminiRoot,
        platform: 'linux',
        expectedRealPath: initialFile.realPath
      })
      expect(swappedIdentity).toMatchObject({ status: 'rejected', detached: false })

      // Changing kind (file -> dir) rejects instead of linking.
      await rm(join(extGemini, 'GEMINI.md'))
      await mkdir(join(extGemini, 'GEMINI.md'))
      const kindChanged = await ensurePosixFileLink({
        profileDir: p2.profileDir,
        targetPath: join(p2.profileDir, 'GEMINI.md'),
        sourcePath: join(extGemini, 'GEMINI.md'),
        geminiRoot,
        platform: 'linux'
      })
      expect(kindChanged).toMatchObject({ status: 'rejected', detached: false })

      // History dir replaced with outside symlink rejects on p2 and detaches on p1.
      await rm(join(extApp, 'brain'), { recursive: true, force: true })
      await symlink(outsideDir, join(extApp, 'brain'), 'dir')
      expect(
        await ensureHistoryDirLink(
          histCtx2,
          join(p2.appDataDir, 'brain'),
          join(extApp, 'brain'),
          initialBrain.realPath
        )
      ).toMatchObject({ status: 'rejected', detached: false })
      expect(
        await ensureHistoryDirLink(
          histCtx1,
          join(p1.appDataDir, 'brain'),
          join(extApp, 'brain'),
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

      // Preserves a user's personal symlink pointing outside ~/.gemini when external source is absent.
      await symlink(join(outsideDir, 'secret.txt'), join(p2.profileDir, 'AGENTS.md'))
      const personal = await ensurePosixFileLink({
        profileDir: p2.profileDir,
        targetPath: join(p2.profileDir, 'AGENTS.md'),
        sourcePath: join(extGemini, 'AGENTS.md'),
        geminiRoot,
        platform: 'linux'
      })
      expect(personal).toMatchObject({ status: 'absent', detached: false })
      expect((await lstat(join(p2.profileDir, 'AGENTS.md'))).isSymbolicLink()).toBe(true)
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

    // Mid-scan disappearance: delete vanish.md right after opendir yields it.
    const raceDir = join(extGemini, 'race-dir')
    await mkdir(raceDir, { recursive: true })
    await writeFile(join(raceDir, 'vanish.md'), 'gone-soon')
    await writeFile(join(raceDir, 'stay.md'), 'still-here')
    const realOpendir = fsPromises.opendir
    vi.spyOn(fsPromises, 'opendir').mockImplementation(async (p, opts) => {
      const handle = await realOpendir(p, opts)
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

    // Mid-read growth: growing past maxFileBytes charges maxFileBytes conservatively against maxBytes.
    const growDir = join(extGemini, 'grow-dir')
    await mkdir(growDir, { recursive: true })
    const growNames = ['g1.md', 'g2.md', 'g3.md']
    for (const name of growNames) {
      await writeFile(join(growDir, name), 'a'.repeat(16))
    }
    const realOpen = fsPromises.open
    vi.spyOn(fsPromises, 'open').mockImplementation(async (p, flags, mode) => {
      const handle = await realOpen(p, flags, mode)
      const pathStr = String(p)
      if (growNames.some((n) => pathStr.endsWith(n))) {
        const origRead = handle.read.bind(handle)
        let grew = false
        handle.read = (async (...args: Parameters<typeof handle.read>) => {
          if (!grew) {
            grew = true
            await appendFile(pathStr, 'b'.repeat(40))
          }
          return origRead(...args)
        }) as typeof handle.read
      }
      return handle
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
    expect(growBudget.bytes).toBe(64)
    expect(growBudget.exhausted).toBe(true)
    expect(growScan.complete).toBe(false)
    expect(growScan.files).toEqual([])
    const finalSizes = await Promise.all(
      growNames.map(async (n) => (await lstat(join(growDir, n))).size)
    )
    expect(finalSizes.filter((s) => s === 16)).toHaveLength(1)

    // Mid-read truncation + restore: stability check rejects empty/inconsistent read.
    const truncDir = join(extGemini, 'trunc-dir')
    await mkdir(truncDir, { recursive: true })
    const hooksPath = join(truncDir, 'hooks.json')
    await writeFile(hooksPath, '{"hooks":["ok"]}')
    vi.spyOn(fsPromises, 'open').mockImplementation(async (p, flags, mode) => {
      const handle = await realOpen(p, flags, mode)
      const pathStr = String(p)
      if (pathStr.endsWith('hooks.json')) {
        const origRead = handle.read.bind(handle)
        let truncated = false
        handle.read = (async (...args: Parameters<typeof handle.read>) => {
          if (!truncated) {
            truncated = true
            await truncate(pathStr, 0)
            const res = await origRead(...args)
            await writeFile(pathStr, '{"hooks":["ok"]}')
            return res
          }
          return origRead(...args)
        }) as typeof handle.read
      }
      return handle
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
        (
          await ensurePosixFileLink({
            profileDir: p.profileDir,
            targetPath: join(p.profileDir, 'GEMINI.md'),
            sourcePath: join(extGemini, 'GEMINI.md'),
            geminiRoot: okRoot,
            platform: 'linux'
          })
        ).status
      ).toBe('linked')

      await chmod(userHome, 0o000)
      try {
        const errRoot = await resolveExternalGeminiRoot(extGemini)
        expect(errRoot.status).toBe('error')
        const preserved = await ensurePosixFileLink({
          profileDir: p.profileDir,
          targetPath: join(p.profileDir, 'GEMINI.md'),
          sourcePath: join(extGemini, 'GEMINI.md'),
          geminiRoot: errRoot,
          platform: 'linux'
        })
        expect(preserved.status).toBe('error')
        expect((await lstat(join(p.profileDir, 'GEMINI.md'))).isSymbolicLink()).toBe(true)
      } finally {
        await chmod(userHome, 0o700)
      }
    }
  )
})
