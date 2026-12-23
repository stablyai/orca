import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { selectCleanDirectoryTargets } from './git-checkpoint-clean-discovery'
import { resolveContainedHostTarget } from './git-checkpoint-file-identity'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { copyGitCheckpointRefIfUnchanged, restoreGitCheckpoint } from './git-checkpoint-restore'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

const execFileAsync = promisify(execFile)
const cleanupDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout.trim()
}

async function createTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-safety-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  return dir
}

async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false
  )
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (current: string) => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else {
        found.push(entry.name)
      }
    }
  }
  await walk(dir)
  return found
}

async function installMockLfsFilter(repo: string): Promise<{
  filterLogPath: string
  lfsObjectsDir: string
}> {
  const filterLogPath = path.join(repo, '.git', 'mock-lfs-calls.log')
  const scriptPath = path.join(repo, '.git', 'mock-lfs-clean.cjs')
  await writeFile(
    scriptPath,
    [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'const crypto = require("node:crypto");',
      'const { execFileSync } = require("node:child_process");',
      'const chunks = [];',
      'process.stdin.on("data", (c) => chunks.push(c));',
      'process.stdin.on("end", () => {',
      '  const buf = Buffer.concat(chunks);',
      '  const sha = crypto.createHash("sha256").update(buf).digest("hex");',
      '  let storage = "";',
      '  try { storage = execFileSync("git", ["config", "--get", "lfs.storage"], { encoding: "utf8" }).trim(); } catch {}',
      '  const gitCommon = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();',
      '  const base = storage ? path.resolve(gitCommon, storage) : path.resolve(gitCommon, "lfs");',
      '  const objPath = path.join(base, "objects", sha.slice(0, 2), sha.slice(2, 4), sha);',
      '  fs.mkdirSync(path.dirname(objPath), { recursive: true });',
      '  fs.writeFileSync(objPath, buf);',
      `  fs.appendFileSync(${JSON.stringify(filterLogPath)}, sha + "\\n");`,
      '  process.stdout.write("version https://git-lfs.github.com/spec/v1\\noid sha256:" + sha + "\\nsize " + buf.length + "\\n");',
      '});'
    ].join('\n'),
    'utf8'
  )
  const quotedScript = scriptPath.replaceAll('\\', '/')
  const quotedNode = process.execPath.replaceAll('\\', '/')
  await git(repo, ['config', 'filter.lfs.clean', `"${quotedNode}" "${quotedScript}"`])
  await git(repo, ['config', 'filter.lfs.smudge', 'cat'])
  return { filterLogPath, lfsObjectsDir: path.join(repo, '.git', 'lfs', 'objects') }
}

installRealWorkerThreadChildProcesses()

describe('git-checkpoint safety invariants (STA-23197, STA-23199, STA-23200)', () => {
  it('STA-23197: refuses restore before mutating workspace when a colliding directory contains ignored files', async () => {
    const repo = await createTempRepo()
    await writeFile(path.join(repo, '.gitignore'), '*.ignored\n', 'utf8')
    await writeFile(path.join(repo, 'other.txt'), 'v1\n', 'utf8')
    await writeFile(path.join(repo, 'target'), 'original-file\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const ref = 'refs/orca/checkpoints/s1/t1'
    await captureGitCheckpoint({ cwd: repo }, ref)

    await writeFile(path.join(repo, 'other.txt'), 'v2-live\n', 'utf8')
    await rm(path.join(repo, 'target'))
    await mkdir(path.join(repo, 'target', 'sub'), { recursive: true })
    await writeFile(path.join(repo, 'target', 'sub', 'precious.ignored'), 'keep-me\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197')
    await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup })).rejects.toThrow(/ignored/i)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'target', 'sub', 'precious.ignored'), 'utf8')).toBe(
      'keep-me\n'
    )
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v2-live\n')

    // Without backup object, restore still refuses before mutating workspace
    await expect(restoreGitCheckpoint({ cwd: repo }, ref)).rejects.toThrow(/ignored/i)
    expect(await readFile(path.join(repo, 'target', 'sub', 'precious.ignored'), 'utf8')).toBe(
      'keep-me\n'
    )

    // RawWorkspaceBackup.capturePath rejects unapproved directory replacement (TOCTOU guard)
    const directBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197-direct')
    await expect(directBackup.capturePath(repo, 'target')).rejects.toThrow(/unverified directory/i)
    await directBackup.cleanup()
  })

  it('STA-23197: refuses colliding directory with ignored or LFS files from a subdirectory workspace', async () => {
    const repo = await createTempRepo()
    await git(repo, ['config', 'filter.lfs.clean', 'git-lfs clean -- %f'])
    await writeFile(path.join(repo, '.gitignore'), '*.ignored\n', 'utf8')
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await mkdir(path.join(repo, 'packages', 'app'), { recursive: true })
    await writeFile(path.join(repo, 'packages', 'app', 'entry'), 'file\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const subCwd = path.join(repo, 'packages', 'app')
    const ref = 'refs/orca/checkpoints/s1/subdir'
    await captureGitCheckpoint({ cwd: subCwd }, ref)

    await rm(path.join(subCwd, 'entry'))
    await mkdir(path.join(subCwd, 'entry'))
    await writeFile(path.join(subCwd, 'entry', 'model.bin'), 'lfs-payload\n', 'utf8')
    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197-sub-lfs')
    await expect(restoreGitCheckpoint({ cwd: subCwd }, ref, { backup })).rejects.toThrow(/LFS/i)
    await backup.cleanup()
    expect(await readFile(path.join(subCwd, 'entry', 'model.bin'), 'utf8')).toBe('lfs-payload\n')
  })

  it('STA-23197: refuses restore when a colliding directory is or contains a nested git repository', async () => {
    const repo = await createTempRepo()
    await writeFile(path.join(repo, 'repo-at-root'), 'file-a\n', 'utf8')
    await writeFile(path.join(repo, 'repo-nested'), 'file-b\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const ref = 'refs/orca/checkpoints/s1/nested'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Case 1: colliding directory itself is a git repo
    await rm(path.join(repo, 'repo-at-root'))
    await mkdir(path.join(repo, 'repo-at-root'))
    await git(path.join(repo, 'repo-at-root'), ['init', '-b', 'main'])
    await writeFile(path.join(repo, 'repo-at-root', 'keep.txt'), 'inside-repo\n', 'utf8')

    const backup1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197-repo1')
    await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup1 })).rejects.toThrow(
      /git repository/i
    )
    await backup1.cleanup()
    expect(await readFile(path.join(repo, 'repo-at-root', 'keep.txt'), 'utf8')).toBe(
      'inside-repo\n'
    )

    // Restore repo-at-root manually and test nested repo inside subdir
    await rm(path.join(repo, 'repo-at-root'), { recursive: true, force: true })
    await writeFile(path.join(repo, 'repo-at-root'), 'file-a\n', 'utf8')
    await rm(path.join(repo, 'repo-nested'))
    await mkdir(path.join(repo, 'repo-nested', 'deep', 'child-repo'), { recursive: true })
    await git(path.join(repo, 'repo-nested', 'deep', 'child-repo'), ['init', '-b', 'main'])

    const backup2 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197-repo2')
    await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup2 })).rejects.toThrow(
      /git repository/i
    )
    await backup2.cleanup()
    expect(await pathExists(path.join(repo, 'repo-nested', 'deep', 'child-repo', '.git'))).toBe(
      true
    )
  })

  it.skipIf(process.platform === 'win32')(
    'STA-23197: refuses restore when a colliding directory contains an ignored broken symlink',
    async () => {
      const repo = await createTempRepo()
      await writeFile(path.join(repo, '.gitignore'), '*.link\n', 'utf8')
      await writeFile(path.join(repo, 'target'), 'file\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/s1/link'
      await captureGitCheckpoint({ cwd: repo }, ref)

      await rm(path.join(repo, 'target'))
      await mkdir(path.join(repo, 'target'))
      await symlink('/nonexistent/ignored-target', path.join(repo, 'target', 'keep.link'))

      const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23197-link')
      await expect(restoreGitCheckpoint({ cwd: repo }, ref, { backup })).rejects.toThrow(/ignored/i)
      await backup.cleanup()
    }
  )

  it('STA-23199: rejects WSL guest paths with backslashes or Windows-aliasing segments', async () => {
    const wslRoots = [
      { baseDir: '/home/user/repo', wslDistro: 'Ubuntu' as const },
      { baseDir: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo', wslDistro: null }
    ]
    const unsafePaths = [
      'src\\secret.env',
      '..\\outside',
      'a/b\\c',
      'trailing\\',
      'src\uF05Csecret.env',
      'secret.env.',
      'secret.env ',
      'dir./file.txt',
      'secret.env:ads',
      'CON',
      'sub/nul.txt',
      'sub/COM\u00b9.txt'
    ]
    for (const root of wslRoots) {
      for (const rel of unsafePaths) {
        expect(resolveContainedHostTarget(root.baseDir, rel, root.wslDistro)).toBeNull()
      }
      expect(
        resolveContainedHostTarget(root.baseDir, 'src/secret.env', root.wslDistro)
      ).not.toBeNull()
      expect(resolveContainedHostTarget(root.baseDir, '.gitignore', root.wslDistro)).not.toBeNull()
    }

    // Fail-closed in RawWorkspaceBackup: capturePath throws and moveOutPath returns 'invalid'
    const dir = await createTempRepo()
    const backup = await RawWorkspaceBackup.create(path.join(dir, '.git'), 'sta23199-backup')
    await expect(
      backup.capturePath('/home/user/repo', 'src\\secret.env', 'Ubuntu')
    ).rejects.toThrow(/unsafe|workspace/i)
    expect(await backup.moveOutPath('/home/user/repo', 'src\\secret.env', 'Ubuntu')).toBe('invalid')
    await backup.cleanup()
  })

  it.skipIf(process.platform === 'win32')(
    'STA-23199: end-to-end WSL restore refuses a literal-backslash untracked path without touching sibling file',
    async () => {
      const repo = await createTempRepo()
      await mkdir(path.join(repo, 'src'), { recursive: true })
      await writeFile(path.join(repo, 'src', 'secret.env'), 'ORIGINAL_SECRET\n', 'utf8')
      await writeFile(path.join(repo, 'tracked.txt'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/wsl/t1'
      await captureGitCheckpoint({ cwd: repo }, ref)

      // Create an untracked file literally named `src\secret.env` alongside tracked `src/secret.env`
      await writeFile(path.join(repo, 'tracked.txt'), 'v2\n', 'utf8')
      await writeFile(path.join(repo, 'src\\secret.env'), 'DECOY\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23199-e2e')
      await expect(
        restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref, { backup })
      ).rejects.toThrow(/Could not move untracked path/i)
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'src', 'secret.env'), 'utf8')).toBe('ORIGINAL_SECRET\n')
      expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v2\n')
    }
  )

  it('STA-23200: checkpoint capture never writes to .git/lfs/objects and restore preserves LFS-filtered files', async () => {
    const repo = await createTempRepo()
    const { filterLogPath, lfsObjectsDir } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await mkdir(path.join(repo, 'sub'), { recursive: true })
    await writeFile(
      path.join(repo, 'sub', '.gitattributes'),
      '*.dat filter=lfs\noverride.bin -filter\n',
      'utf8'
    )
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v1-bytes\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'model.dat'), 'dat-v1-bytes\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'override.bin'), 'ov-v1\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'export const v = 1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const initialLfsObjects = await listFilesRecursive(lfsObjectsDir)
    await writeFile(filterLogPath, '', 'utf8')

    // Turn 1: modify tracked LFS files (including same-size edit), untracked LFS files, and regular code
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v2-bytes\n', 'utf8') // same length as v1!
    await writeFile(path.join(repo, 'sub', 'model.dat'), 'dat-v2-larger-payload\n', 'utf8')
    await writeFile(path.join(repo, 'untracked.bin'), 'untracked-lfs\n', 'utf8')
    await mkdir(path.join(repo, 'mixed-dir'), { recursive: true })
    await writeFile(path.join(repo, 'mixed-dir', 'keep.bin'), 'mixed-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'mixed-dir', 'drop.txt'), 'mixed-txt\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'override.bin'), 'ov-v2\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'export const v = 2\n', 'utf8')

    const ref1 = 'refs/orca/checkpoints/lfs/t1'
    await captureGitCheckpoint({ cwd: repo }, ref1)

    // Turn 2: unchanged non-LFS files, new LFS payload -> copyGitCheckpointRefIfUnchanged should succeed without calling clean filter
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v3-another-payload\n', 'utf8')
    const ref2 = 'refs/orca/checkpoints/lfs/t2'
    expect(await copyGitCheckpointRefIfUnchanged({ cwd: repo }, ref1, ref2)).toBe(true)

    // Turn 3: dirty non-LFS edit + another LFS payload
    await writeFile(path.join(repo, 'code.ts'), 'export const v = 3\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'override.bin'), 'ov-v3\n', 'utf8')
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v4-final-payload\n', 'utf8')
    await writeFile(path.join(repo, 'mixed-dir', 'after.txt'), 'remove-on-rewind\n', 'utf8')
    await mkdir(path.join(repo, 'lfs-only-dir'), { recursive: true })
    await writeFile(path.join(repo, 'lfs-only-dir', 'only.bin'), 'keep-only-bin\n', 'utf8')
    const ref3 = 'refs/orca/checkpoints/lfs/t3'
    await captureGitCheckpoint({ cwd: repo }, ref3)

    // Zero new LFS objects written & zero mock filter invocations during captures!
    expect(await listFilesRecursive(lfsObjectsDir)).toEqual(initialLfsObjects)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')

    // Verify raw LFS payload was NOT dumped into .git/objects either (object-format agnostic via git hash-object)
    const rawBlobOid = await git(repo, ['hash-object', '--no-filters', 'asset.bin'])
    await expect(git(repo, ['cat-file', '-e', rawBlobOid])).rejects.toThrow()

    // Restore to Turn 1: non-LFS tracked edits and non-LFS untracked files in mixed dirs are cleaned while LFS files stay intact
    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23200-restore')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref1, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('export const v = 2\n')
    expect(await readFile(path.join(repo, 'sub', 'override.bin'), 'utf8')).toBe('ov-v2\n')
    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('*.bin filter=lfs\n')
    expect(await pathExists(path.join(repo, 'mixed-dir', 'after.txt'))).toBe(false)

    // Also verify tracked non-LFS files still restore when live .gitattributes was edited to `* filter=lfs`
    await writeFile(path.join(repo, 'code.ts'), 'export const v = 4\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'override.bin'), 'ov-v4\n', 'utf8')
    await writeFile(path.join(repo, '.gitattributes'), '* filter=lfs\n', 'utf8')
    const starBackup = await RawWorkspaceBackup.create(
      path.join(repo, '.git'),
      'sta23200-restore-star'
    )
    expect(await restoreGitCheckpoint({ cwd: repo }, ref1, { backup: starBackup })).toBe(true)
    await starBackup.cleanup()

    // Non-LFS tracked files (including -filter override and .gitattributes) are restored to Turn 1
    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('export const v = 2\n')
    expect(await readFile(path.join(repo, 'sub', 'override.bin'), 'utf8')).toBe('ov-v2\n')
    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('*.bin filter=lfs\n')

    // All LFS-filtered files (tracked, untracked, mixed dir, lfs-only dir) are preserved intact!
    expect(await readFile(path.join(repo, 'asset.bin'), 'utf8')).toBe('lfs-v4-final-payload\n')
    expect(await readFile(path.join(repo, 'sub', 'model.dat'), 'utf8')).toBe(
      'dat-v2-larger-payload\n'
    )
    expect(await readFile(path.join(repo, 'untracked.bin'), 'utf8')).toBe('untracked-lfs\n')
    expect(await readFile(path.join(repo, 'mixed-dir', 'keep.bin'), 'utf8')).toBe('mixed-lfs\n')
    expect(await readFile(path.join(repo, 'lfs-only-dir', 'only.bin'), 'utf8')).toBe(
      'keep-only-bin\n'
    )

    // Still zero new LFS objects after restore!
    expect(await listFilesRecursive(lfsObjectsDir)).toEqual(initialLfsObjects)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')

    // Non-LFS config produces empty filter list; standard + custom git-lfs / git lfs filters are discovered
    expect(listLfsFilterNames('filter.other.clean\ncat\0')).toEqual([])
    expect(
      listLfsFilterNames(
        'filter.lfs.clean\ngit-lfs clean -- %f\0filter.custom.process\ngit lfs filter-process\0filter.other.clean\ncat\0'
      )
    ).toEqual(['lfs', 'custom'])
  })

  it('STA-23200: captures .gitattributes raw even under `* filter=lfs` so capture and restore agree', async () => {
    const repo = await createTempRepo()
    const { filterLogPath, lfsObjectsDir } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'a.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    // Turn 1: agent writes `* filter=lfs` and edits a.ts; then Turn 2 baseline C2 is captured
    await writeFile(path.join(repo, '.gitattributes'), '* filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'a.ts'), 'v2-turn1\n', 'utf8')
    const ref2 = 'refs/orca/checkpoints/attr-star/t2'
    await captureGitCheckpoint({ cwd: repo }, ref2)
    expect(await listFilesRecursive(lfsObjectsDir)).toEqual([])
    expect(await readFile(filterLogPath, 'utf8')).toBe('')

    // Turn 2: agent reverts .gitattributes and edits another file; rewinding to C2 must NOT clobber a.ts with v1
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23200-attr-star')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref2, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('* filter=lfs\n')
    expect(await readFile(path.join(repo, 'a.ts'), 'utf8')).toBe('v2-turn1\n')
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it('STA-23280: preserves untracked live-LFS payloads across tracked, untracked, hidden-by-gitignore, and reverse .gitattributes transitions', async () => {
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.dat filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), '', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23280/t1'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Live workspace adds *.bin LFS rule, hides hidden.bin behind tracked .gitignore, adds untracked subdir .gitattributes, and creates payloads
    await writeFile(
      path.join(repo, '.gitattributes'),
      '*.dat filter=lfs\n*.bin filter=lfs\n',
      'utf8'
    )
    await writeFile(path.join(repo, '.gitignore'), 'hidden.bin\n', 'utf8')
    await writeFile(path.join(repo, 'payload.bin'), 'top-level-live-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.bin'), 'gitignore-hidden-live-lfs\n', 'utf8')
    await mkdir(path.join(repo, 'mixed'), { recursive: true })
    await writeFile(path.join(repo, 'mixed', 'payload.bin'), 'mixed-live-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'mixed', 'extra.txt'), 'remove-me\n', 'utf8')
    await mkdir(path.join(repo, 'sub-attr'), { recursive: true })
    await writeFile(path.join(repo, 'sub-attr', '.gitattributes'), '* filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'sub-attr', 'sub-payload.raw'), 'sub-live-lfs\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-live')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('*.dat filter=lfs\n')
    expect(await readFile(path.join(repo, 'payload.bin'), 'utf8')).toBe('top-level-live-lfs\n')
    expect(await readFile(path.join(repo, 'hidden.bin'), 'utf8')).toBe(
      'gitignore-hidden-live-lfs\n'
    )
    expect(await readFile(path.join(repo, 'mixed', 'payload.bin'), 'utf8')).toBe('mixed-live-lfs\n')
    expect(await pathExists(path.join(repo, 'mixed', 'extra.txt'))).toBe(false)
    expect(await pathExists(path.join(repo, 'sub-attr', '.gitattributes'))).toBe(false)
    expect(await readFile(path.join(repo, 'sub-attr', 'sub-payload.raw'), 'utf8')).toBe(
      'sub-live-lfs\n'
    )

    // Reverse transition (live removes checkpoint's *.dat rule) + .git/info/attributes + no-backup path all preserve LFS payloads
    await writeFile(path.join(repo, '.gitattributes'), '', 'utf8')
    await writeFile(path.join(repo, 'checkpoint-lfs.dat'), 'checkpoint-rule-lfs\n', 'utf8')
    await writeFile(path.join(repo, '.git', 'info', 'attributes'), '*.info filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'info-lfs.info'), 'info-rule-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'ordinary.txt'), 'remove-no-backup\n', 'utf8')

    expect(await restoreGitCheckpoint({ cwd: repo }, ref)).toBe(true)
    expect(await readFile(path.join(repo, 'checkpoint-lfs.dat'), 'utf8')).toBe(
      'checkpoint-rule-lfs\n'
    )
    expect(await readFile(path.join(repo, 'info-lfs.info'), 'utf8')).toBe('info-rule-lfs\n')
    expect(await pathExists(path.join(repo, 'ordinary.txt'))).toBe(false)

    // Root `[attr]live-lfs filter=lfs` macro combined with an ignored nested `macro-sub/.gitattributes` applying `*.mbin live-lfs`
    await writeFile(path.join(repo, '.gitattributes'), '[attr]live-lfs filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'macro-sub/\n', 'utf8')
    await mkdir(path.join(repo, 'macro-sub'), { recursive: true })
    await writeFile(path.join(repo, 'macro-sub', '.gitattributes'), '*.mbin live-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'macro-sub', 'asset.mbin'), 'macro-nested-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'macro-sub', 'drop.txt'), 'macro-drop\n', 'utf8')

    const macroBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-macro')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: macroBackup })).toBe(true)
    await macroBackup.cleanup()

    expect(await readFile(path.join(repo, 'macro-sub', 'asset.mbin'), 'utf8')).toBe(
      'macro-nested-lfs\n'
    )
    expect(await pathExists(path.join(repo, 'macro-sub', 'drop.txt'))).toBe(false)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it('STA-23280: preserves untracked LFS files from both tracked and wholly untracked subdirectory workspaces', async () => {
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.rootbin filter=lfs\n', 'utf8')
    await mkdir(path.join(repo, 'packages', 'app'), { recursive: true })
    await writeFile(path.join(repo, 'packages', 'app', '.gitattributes'), '', 'utf8')
    await writeFile(path.join(repo, 'packages', 'app', '.gitignore'), '', 'utf8')
    await writeFile(path.join(repo, 'packages', 'app', 'index.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    // Case 1: tracked subdirectory workspace (`cwdPrefix = packages/app/`) with tracked .gitattributes + .gitignore transition
    const appCwd = path.join(repo, 'packages', 'app')
    const appRef = 'refs/orca/checkpoints/sta23280/subdir-tracked'
    await captureGitCheckpoint({ cwd: appCwd }, appRef)

    await writeFile(path.join(appCwd, '.gitattributes'), '*.localbin filter=lfs\n', 'utf8')
    await writeFile(path.join(appCwd, '.gitignore'), 'hidden.localbin\n', 'utf8')
    await writeFile(path.join(appCwd, 'hidden.localbin'), 'keep-hidden-subdir\n', 'utf8')
    await writeFile(path.join(appCwd, 'root-match.rootbin'), 'keep-root-rule\n', 'utf8')
    await writeFile(path.join(appCwd, 'drop.txt'), 'remove-subdir\n', 'utf8')

    const appBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-sub-app')
    expect(await restoreGitCheckpoint({ cwd: appCwd }, appRef, { backup: appBackup })).toBe(true)
    await appBackup.cleanup()

    expect(await readFile(path.join(appCwd, 'hidden.localbin'), 'utf8')).toBe(
      'keep-hidden-subdir\n'
    )
    expect(await readFile(path.join(appCwd, 'root-match.rootbin'), 'utf8')).toBe('keep-root-rule\n')
    expect(await pathExists(path.join(appCwd, 'drop.txt'))).toBe(false)

    // Case 2: wholly untracked subdirectory workspace where `git clean -fdn` emits `./x` without a trailing slash
    const pkgCwd = path.join(repo, 'pkg')
    await mkdir(pkgCwd, { recursive: true })
    const pkgRef = 'refs/orca/checkpoints/sta23280/subdir-untracked'
    await captureGitCheckpoint({ cwd: pkgCwd }, pkgRef)

    await mkdir(path.join(pkgCwd, 'x'), { recursive: true })
    await writeFile(path.join(pkgCwd, 'a.rootbin'), 'keep-a\n', 'utf8')
    await writeFile(path.join(pkgCwd, 'b.txt'), 'drop-b\n', 'utf8')
    await writeFile(path.join(pkgCwd, 'x', 'keep.rootbin'), 'keep-nested\n', 'utf8')
    await writeFile(path.join(pkgCwd, 'x', 'drop.txt'), 'drop-nested\n', 'utf8')

    const pkgBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-sub-pkg')
    expect(await restoreGitCheckpoint({ cwd: pkgCwd }, pkgRef, { backup: pkgBackup })).toBe(true)
    await pkgBackup.cleanup()

    expect(await readFile(path.join(pkgCwd, 'a.rootbin'), 'utf8')).toBe('keep-a\n')
    expect(await pathExists(path.join(pkgCwd, 'b.txt'))).toBe(false)
    expect(await readFile(path.join(pkgCwd, 'x', 'keep.rootbin'), 'utf8')).toBe('keep-nested\n')
    expect(await pathExists(path.join(pkgCwd, 'x', 'drop.txt'))).toBe(false)

    // Same wholly untracked subdirectory check without backup object
    await writeFile(path.join(pkgCwd, 'x', 'drop2.txt'), 'drop-no-backup\n', 'utf8')
    expect(await restoreGitCheckpoint({ cwd: pkgCwd }, pkgRef)).toBe(true)
    expect(await readFile(path.join(pkgCwd, 'x', 'keep.rootbin'), 'utf8')).toBe('keep-nested\n')
    expect(await pathExists(path.join(pkgCwd, 'x', 'drop2.txt'))).toBe(false)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it.skipIf(process.platform !== 'linux')(
    'STA-23280: case-variant .GitAttributes beside live .gitattributes on case-sensitive FS does not clobber live LFS rules',
    async () => {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, '.gitattributes'), '', 'utf8')
      await writeFile(path.join(repo, '.gitignore'), '', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/sta23280/case-variant'
      await captureGitCheckpoint({ cwd: repo }, ref)

      await writeFile(path.join(repo, '.gitattributes'), '* filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, '.GitAttributes'), 'lfs-payload-named-case-variant\n', 'utf8')
      await writeFile(path.join(repo, '.gitignore'), 'hidden.bin\n', 'utf8')
      await writeFile(path.join(repo, 'hidden.bin'), 'keep-case-sensitive\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-case')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'hidden.bin'), 'utf8')).toBe('keep-case-sensitive\n')
      // On case-sensitive Linux, `.GitAttributes` is an ordinary file matched by `* filter=lfs` and must be preserved.
      expect(await readFile(path.join(repo, '.GitAttributes'), 'utf8')).toBe(
        'lfs-payload-named-case-variant\n'
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'STA-23280: WSL preflight carries live LFS protections through restore without deleting live-LFS payloads',
    async () => {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, '.gitattributes'), '', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/sta23280/wsl'
      await captureGitCheckpoint({ cwd: repo }, ref)

      await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'wsl-payload.bin'), 'keep-on-wsl\n', 'utf8')
      await mkdir(path.join(repo, 'wsl-mixed'), { recursive: true })
      await writeFile(path.join(repo, 'wsl-mixed', 'keep.bin'), 'keep-mixed-wsl\n', 'utf8')
      await writeFile(path.join(repo, 'wsl-mixed', 'drop.txt'), 'drop-mixed-wsl\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-wsl')
      expect(await restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref, { backup })).toBe(
        true
      )
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'wsl-payload.bin'), 'utf8')).toBe('keep-on-wsl\n')
      expect(await readFile(path.join(repo, 'wsl-mixed', 'keep.bin'), 'utf8')).toBe(
        'keep-mixed-wsl\n'
      )
      expect(await pathExists(path.join(repo, 'wsl-mixed', 'drop.txt'))).toBe(false)
    }
  )

  it('STA-23280: preserves untracked LFS files protected only by live-index .gitattributes after unstaged deletion', async () => {
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitattributes'), '*.dat filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), '', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await writeFile(path.join(repo, 'collide'), 'orig-file\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23280/live-index'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Stage newer root, nested, deep, and macro LFS rules in live index, then delete on-disk .gitattributes (unstaged deletion)
    await writeFile(
      path.join(repo, '.gitattributes'),
      '[attr]idx-lfs filter=lfs\n*.dat filter=lfs\n*.bin filter=lfs\n',
      'utf8'
    )
    await mkdir(path.join(repo, 'sub'), { recursive: true })
    await writeFile(path.join(repo, 'sub', '.gitattributes'), '*.mbin idx-lfs\n', 'utf8')
    await mkdir(path.join(repo, 'a', 'b', 'c'), { recursive: true })
    await writeFile(path.join(repo, 'a', 'b', 'c', '.gitattributes'), '*.deep filter=lfs\n', 'utf8')
    await git(repo, ['add', '.gitattributes', 'sub/.gitattributes', 'a/b/c/.gitattributes'])
    await rm(path.join(repo, '.gitattributes'))
    await rm(path.join(repo, 'sub', '.gitattributes'))
    await rm(path.join(repo, 'a', 'b', 'c', '.gitattributes'))

    // First verify colliding-directory preflight refuses when only live-index .gitattributes protects an LFS file inside
    await rm(path.join(repo, 'collide'))
    await mkdir(path.join(repo, 'collide'))
    await writeFile(path.join(repo, 'collide', 'precious.bin'), 'collide-live-index-lfs\n', 'utf8')
    const collideBackup = await RawWorkspaceBackup.create(
      path.join(repo, '.git'),
      'sta23280-idx-collide'
    )
    await expect(
      restoreGitCheckpoint({ cwd: repo }, ref, { backup: collideBackup })
    ).rejects.toThrow(/LFS/i)
    await collideBackup.cleanup()
    expect(await readFile(path.join(repo, 'collide', 'precious.bin'), 'utf8')).toBe(
      'collide-live-index-lfs\n'
    )
    await rm(path.join(repo, 'collide'), { recursive: true, force: true })
    await writeFile(path.join(repo, 'collide'), 'orig-file\n', 'utf8')

    // Now test root, mixed dir, hidden-by-gitignore, nested macro, and deep nested live-index LFS rules
    await writeFile(path.join(repo, '.gitignore'), 'hidden.bin\n', 'utf8')
    await writeFile(path.join(repo, 'payload.bin'), 'root-live-index-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.bin'), 'hidden-live-index-lfs\n', 'utf8')
    await mkdir(path.join(repo, 'mixed'), { recursive: true })
    await writeFile(path.join(repo, 'mixed', 'payload.bin'), 'mixed-live-index-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'mixed', 'extra.txt'), 'remove-mixed\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'nested.mbin'), 'macro-live-index-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'sub', 'drop.txt'), 'remove-sub\n', 'utf8')
    await writeFile(path.join(repo, 'a', 'b', 'c', 'deep.deep'), 'deep-live-index-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'a', 'b', 'c', 'drop.txt'), 'remove-deep\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-idx-live')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('*.dat filter=lfs\n')
    expect(await readFile(path.join(repo, 'payload.bin'), 'utf8')).toBe('root-live-index-lfs\n')
    expect(await readFile(path.join(repo, 'hidden.bin'), 'utf8')).toBe('hidden-live-index-lfs\n')
    expect(await readFile(path.join(repo, 'mixed', 'payload.bin'), 'utf8')).toBe(
      'mixed-live-index-lfs\n'
    )
    expect(await pathExists(path.join(repo, 'mixed', 'extra.txt'))).toBe(false)
    expect(await readFile(path.join(repo, 'sub', 'nested.mbin'), 'utf8')).toBe(
      'macro-live-index-lfs\n'
    )
    expect(await pathExists(path.join(repo, 'sub', 'drop.txt'))).toBe(false)
    expect(await readFile(path.join(repo, 'a', 'b', 'c', 'deep.deep'), 'utf8')).toBe(
      'deep-live-index-lfs\n'
    )
    expect(await pathExists(path.join(repo, 'a', 'b', 'c', 'drop.txt'))).toBe(false)

    // Worktree .gitattributes explicitly overriding live index (`*.bin -filter`) follows Git precedence
    await writeFile(path.join(repo, '.gitattributes'), '*.bin -filter\n', 'utf8')
    await writeFile(path.join(repo, 'overridden.bin'), 'drop-when-worktree-unsets\n', 'utf8')
    const overrideBackup = await RawWorkspaceBackup.create(
      path.join(repo, '.git'),
      'sta23280-idx-override'
    )
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: overrideBackup })).toBe(true)
    await overrideBackup.cleanup()
    expect(await pathExists(path.join(repo, 'overridden.bin'))).toBe(false)

    // Checkpoint with NO .gitattributes at all: newly staged then worktree-deleted .gitattributes still protects untracked LFS
    const noAttrRepo = await createTempRepo()
    await installMockLfsFilter(noAttrRepo)
    await writeFile(path.join(noAttrRepo, 'code.ts'), 'v1\n', 'utf8')
    await git(noAttrRepo, ['add', '.'])
    await git(noAttrRepo, ['commit', '-m', 'init'])
    const noAttrRef = 'refs/orca/checkpoints/sta23280/no-ckpt-attr'
    await captureGitCheckpoint({ cwd: noAttrRepo }, noAttrRef)

    await writeFile(path.join(noAttrRepo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
    await git(noAttrRepo, ['add', '.gitattributes'])
    await rm(path.join(noAttrRepo, '.gitattributes'))
    await writeFile(path.join(noAttrRepo, 'solo.bin'), 'keep-without-ckpt-attr\n', 'utf8')
    await writeFile(path.join(noAttrRepo, 'drop.txt'), 'drop-without-ckpt-attr\n', 'utf8')
    const noAttrBackup = await RawWorkspaceBackup.create(
      path.join(noAttrRepo, '.git'),
      'sta23280-no-ckpt-attr'
    )
    expect(
      await restoreGitCheckpoint({ cwd: noAttrRepo }, noAttrRef, { backup: noAttrBackup })
    ).toBe(true)
    await noAttrBackup.cleanup()
    expect(await readFile(path.join(noAttrRepo, 'solo.bin'), 'utf8')).toBe(
      'keep-without-ckpt-attr\n'
    )
    expect(await pathExists(path.join(noAttrRepo, 'drop.txt'))).toBe(false)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it.skipIf(process.platform === 'win32')(
    'STA-23280: WSL preflight and clean preserve untracked LFS files under live-index-only .gitattributes',
    async () => {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, '.gitattributes'), '', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/sta23280/wsl-live-index'
      await captureGitCheckpoint({ cwd: repo }, ref)

      await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n', 'utf8')
      await git(repo, ['add', '.gitattributes'])
      await rm(path.join(repo, '.gitattributes'))
      await writeFile(path.join(repo, 'wsl-idx-payload.bin'), 'keep-wsl-idx\n', 'utf8')
      await mkdir(path.join(repo, 'wsl-idx-mixed'), { recursive: true })
      await writeFile(path.join(repo, 'wsl-idx-mixed', 'keep.bin'), 'keep-wsl-idx-mixed\n', 'utf8')
      await writeFile(path.join(repo, 'wsl-idx-mixed', 'drop.txt'), 'drop-wsl-idx-mixed\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23280-wsl-idx')
      expect(await restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref, { backup })).toBe(
        true
      )
      await backup.cleanup()

      expect(await readFile(path.join(repo, 'wsl-idx-payload.bin'), 'utf8')).toBe('keep-wsl-idx\n')
      expect(await readFile(path.join(repo, 'wsl-idx-mixed', 'keep.bin'), 'utf8')).toBe(
        'keep-wsl-idx-mixed\n'
      )
      expect(await pathExists(path.join(repo, 'wsl-idx-mixed', 'drop.txt'))).toBe(false)
    }
  )

  it('STA-23283: selects mixed-LFS directory clean targets linearly with exact prefix boundaries', () => {
    const dirCandidates: string[] = ['plain/', 'plain-2/', 'lfs-only/', 'deep/']
    const dirFiles: string[] = [
      'plain/a.txt',
      'plain-2/b.txt',
      'lfs-only/only.bin',
      'deep/a/b/c/keep.bin',
      'deep/a/b/c/drop.txt',
      'deep/top-drop.txt'
    ]
    const protectedFiles = new Set<string>(['lfs-only/only.bin', 'deep/a/b/c/keep.bin'])

    const mixedCount = 7500
    for (let i = 0; i < mixedCount; i++) {
      const dir = i === 0 ? './dir-0/' : `dir-${i}/`
      dirCandidates.push(dir)
      const keep = `dir-${i}/keep.bin`
      const drop = `dir-${i}/drop.txt`
      dirFiles.push(keep, drop)
      protectedFiles.add(keep)
    }
    // Common-prefix trap: `dir-1` vs `dir-10` and `prefix/` (non-mixed) vs `prefix-mixed/` (mixed)
    dirCandidates.push('prefix/', 'prefix-mixed//')
    dirFiles.push('prefix/ok.txt', 'prefix-mixed/keep.bin', 'prefix-mixed/drop.txt')
    protectedFiles.add('prefix-mixed/keep.bin')

    const { wholeDirs, mixedFiles } = selectCleanDirectoryTargets(
      dirCandidates,
      dirFiles,
      protectedFiles
    )

    expect(wholeDirs).toEqual(['plain/', 'plain-2/', 'prefix/'])
    expect(mixedFiles).toHaveLength(mixedCount + 3)
    expect(mixedFiles[0]).toBe('deep/a/b/c/drop.txt')
    expect(mixedFiles[1]).toBe('deep/top-drop.txt')
    expect(mixedFiles[2]).toBe('dir-0/drop.txt')
    expect(mixedFiles.at(-1)).toBe('prefix-mixed/drop.txt')
    expect(mixedFiles.some((file) => protectedFiles.has(file))).toBe(false)

    // Root `./` candidate with protected files must never emit `./` or sibling dirs as whole removable directories
    const rootResult = selectCleanDirectoryTargets(
      ['./', 'plain/'],
      ['a.bin', 'b.txt', 'x/keep.bin', 'x/drop.txt', 'plain/ok.txt'],
      new Set(['a.bin', 'x/keep.bin'])
    )
    expect(rootResult).toEqual({
      wholeDirs: [],
      mixedFiles: ['b.txt', 'x/drop.txt', 'plain/ok.txt']
    })
  })
})
