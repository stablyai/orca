import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { resolveContainedHostTarget } from './git-checkpoint-file-identity'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { copyGitCheckpointRefIfUnchanged, restoreGitCheckpoint } from './git-checkpoint-restore'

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
      'sub/nul.txt'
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

    // Verify raw LFS payload was NOT dumped into .git/objects either
    const rawBlobOid = createHash('sha1')
      .update(`blob ${Buffer.byteLength('lfs-v4-final-payload\n')}\0lfs-v4-final-payload\n`)
      .digest('hex')
    await expect(git(repo, ['cat-file', '-e', rawBlobOid])).rejects.toThrow()

    // Also test restore when live .gitattributes was edited during the turn to mark everything LFS!
    await writeFile(path.join(repo, '.gitattributes'), '* filter=lfs\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23200-restore')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref1, { backup })).toBe(true)
    await backup.cleanup()

    // Non-LFS files (including -filter override and .gitattributes) are restored to Turn 1
    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('export const v = 2\n')
    expect(await readFile(path.join(repo, 'sub', 'override.bin'), 'utf8')).toBe('ov-v2\n')
    expect(await readFile(path.join(repo, '.gitattributes'), 'utf8')).toBe('*.bin filter=lfs\n')
    expect(await pathExists(path.join(repo, 'mixed-dir', 'after.txt'))).toBe(false)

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
})
