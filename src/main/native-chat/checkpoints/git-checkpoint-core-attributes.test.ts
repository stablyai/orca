import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
import { restoreGitCheckpoint } from './git-checkpoint-restore'

const execFileAsync = promisify(execFile)
const cleanupDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

const INHERITED_GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES'
] as const

async function git(cwd: string, args: string[], envOverrides?: NodeJS.ProcessEnv): Promise<string> {
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env }
  for (const key of INHERITED_GIT_ENV_KEYS) {
    delete cleanEnv[key]
  }
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...cleanEnv,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...envOverrides
    }
  })
  return stdout.trim()
}

async function createTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-core-attrs-'))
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

async function installMockLfsFilter(repo: string): Promise<{ filterLogPath: string }> {
  const gitCommonDir = path.resolve(repo, await git(repo, ['rev-parse', '--git-common-dir']))
  const filterLogPath = path.join(gitCommonDir, 'mock-lfs-calls.log')
  const scriptPath = path.join(gitCommonDir, 'mock-lfs-clean.cjs')
  await writeFile(
    scriptPath,
    [
      'const fs = require("node:fs");',
      'const crypto = require("node:crypto");',
      'const chunks = [];',
      'process.stdin.on("data", (c) => chunks.push(c));',
      'process.stdin.on("end", () => {',
      '  const buf = Buffer.concat(chunks);',
      '  const sha = crypto.createHash("sha256").update(buf).digest("hex");',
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
  await writeFile(filterLogPath, '', 'utf8')
  return { filterLogPath }
}

async function listTempRestoreFiles(gitDir: string): Promise<string[]> {
  const entries = await readdir(gitDir)
  return entries.filter((name) => name.startsWith('orca-restore-'))
}

describe('git-checkpoint core.attributesFile and info/attributes safety (STA-23419)', () => {
  it('preserves untracked LFS payloads across root, mixed dir, gitignore-hidden, and macro+nested rules with no .gitattributes', async () => {
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await git(repo, ['config', 'core.attributesFile', 'config/my.attrs'])
    await mkdir(path.join(repo, 'config'), { recursive: true })
    await writeFile(path.join(repo, 'config', 'my.attrs'), '', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), '', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23419/tracked-core'
    await captureGitCheckpoint({ cwd: repo }, ref)

    await writeFile(
      path.join(repo, 'config', 'my.attrs'),
      '[attr]core-lfs filter=lfs\n*.bin filter=lfs\n',
      'utf8'
    )
    await writeFile(path.join(repo, '.gitignore'), 'hidden.bin\nmacro-sub/\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
    await writeFile(path.join(repo, 'payload.bin'), 'sole-copy-root-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.bin'), 'sole-copy-hidden-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'drop.txt'), 'remove-root\n', 'utf8')
    await mkdir(path.join(repo, 'mixed'), { recursive: true })
    await writeFile(path.join(repo, 'mixed', 'keep.bin'), 'mixed-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'mixed', 'drop.txt'), 'remove-mixed\n', 'utf8')
    await mkdir(path.join(repo, 'macro-sub'), { recursive: true })
    await writeFile(path.join(repo, 'macro-sub', '.gitattributes'), '*.mbin core-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'macro-sub', 'asset.mbin'), 'macro-nested-lfs\n', 'utf8')
    await writeFile(path.join(repo, 'macro-sub', 'drop.txt'), 'remove-macro\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-tracked')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'config', 'my.attrs'), 'utf8')).toBe('')
    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'payload.bin'), 'utf8')).toBe('sole-copy-root-lfs\n')
    expect(await readFile(path.join(repo, 'hidden.bin'), 'utf8')).toBe('sole-copy-hidden-lfs\n')
    expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)
    expect(await readFile(path.join(repo, 'mixed', 'keep.bin'), 'utf8')).toBe('mixed-lfs\n')
    expect(await pathExists(path.join(repo, 'mixed', 'drop.txt'))).toBe(false)
    expect(await readFile(path.join(repo, 'macro-sub', 'asset.mbin'), 'utf8')).toBe(
      'macro-nested-lfs\n'
    )
    expect(await pathExists(path.join(repo, 'macro-sub', 'drop.txt'))).toBe(false)
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
    expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])
  })

  it('refuses colliding directory and blocking ancestor file protected only by live core.attributesFile', async () => {
    const repo = await createTempRepo()
    await installMockLfsFilter(repo)
    await git(repo, ['config', 'core.attributesFile', 'config/my.attrs'])
    await mkdir(path.join(repo, 'config', 'nested'), { recursive: true })
    await writeFile(path.join(repo, 'config', 'my.attrs'), '', 'utf8')
    await writeFile(path.join(repo, 'collide'), 'orig-file\n', 'utf8')
    await writeFile(path.join(repo, 'config', 'nested', 'leaf.txt'), 'leaf\n', 'utf8')
    await writeFile(path.join(repo, 'other.txt'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const ref = 'refs/orca/checkpoints/sta23419/preflight'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Case 1: colliding directory contains LFS file protected only by live core.attributesFile
    await writeFile(path.join(repo, 'config', 'my.attrs'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'other.txt'), 'v2-live\n', 'utf8')
    await rm(path.join(repo, 'collide'))
    await mkdir(path.join(repo, 'collide'))
    await writeFile(path.join(repo, 'collide', 'precious.bin'), 'keep-collide\n', 'utf8')

    const collideBackup = await RawWorkspaceBackup.create(
      path.join(repo, '.git'),
      'sta23419-collide'
    )
    await expect(
      restoreGitCheckpoint({ cwd: repo }, ref, { backup: collideBackup })
    ).rejects.toThrow(/LFS/i)
    await collideBackup.cleanup()
    expect(await readFile(path.join(repo, 'collide', 'precious.bin'), 'utf8')).toBe(
      'keep-collide\n'
    )
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v2-live\n')

    // Case 2: blocking ancestor file protected only by live core.attributesFile
    await rm(path.join(repo, 'collide'), { recursive: true, force: true })
    await writeFile(path.join(repo, 'collide'), 'orig-file\n', 'utf8')
    await writeFile(path.join(repo, 'config', 'my.attrs'), 'config/nested filter=lfs\n', 'utf8')
    await rm(path.join(repo, 'config', 'nested'), { recursive: true, force: true })
    await writeFile(path.join(repo, 'config', 'nested'), 'blocking-lfs-file\n', 'utf8')

    await expect(restoreGitCheckpoint({ cwd: repo }, ref)).rejects.toThrow(/LFS/i)
    expect(await readFile(path.join(repo, 'config', 'nested'), 'utf8')).toBe('blocking-lfs-file\n')
    expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v2-live\n')
    expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])
  })

  it('honors Git precedence when untracked .gitattributes overrides core.attributesFile with -filter', async () => {
    const repo = await createTempRepo()
    await installMockLfsFilter(repo)
    await git(repo, ['config', 'core.attributesFile', 'config/my.attrs'])
    await mkdir(path.join(repo, 'config'), { recursive: true })
    await writeFile(path.join(repo, 'config', 'my.attrs'), '', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const ref = 'refs/orca/checkpoints/sta23419/precedence'
    await captureGitCheckpoint({ cwd: repo }, ref)

    await writeFile(path.join(repo, 'config', 'my.attrs'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, '.gitattributes'), 'overridden.bin -filter\n', 'utf8')
    await writeFile(path.join(repo, 'keep.bin'), 'keep-me\n', 'utf8')
    await writeFile(path.join(repo, 'overridden.bin'), 'drop-me\n', 'utf8')

    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-prec')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'keep.bin'), 'utf8')).toBe('keep-me\n')
    expect(await pathExists(path.join(repo, 'overridden.bin'))).toBe(false)
    expect(await pathExists(path.join(repo, '.gitattributes'))).toBe(false)
  })

  it('preserves LFS payloads with untracked core.attributesFile across multi-pass gitignore reveal and * filter=lfs', async () => {
    const repo = await createTempRepo()
    await installMockLfsFilter(repo)
    await git(repo, ['config', 'core.attributesFile', 'untracked.attrs'])
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const ref = 'refs/orca/checkpoints/sta23419/untracked-core'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Pass 1 cleans both untracked.attrs and untracked .gitignore; pass 2 reveals hidden.bin -> must stay protected!
    await writeFile(path.join(repo, 'untracked.attrs'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'hidden.bin\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.bin'), 'keep-after-pass1\n', 'utf8')
    await writeFile(path.join(repo, 'drop.txt'), 'remove-me\n', 'utf8')

    const backup1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-untracked1')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup1 })).toBe(true)
    await backup1.cleanup()

    expect(await readFile(path.join(repo, 'hidden.bin'), 'utf8')).toBe('keep-after-pass1\n')
    expect(await pathExists(path.join(repo, 'untracked.attrs'))).toBe(false)
    expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)

    // Untracked core.attributesFile containing `* filter=lfs` preserves payload safely without looping or deleting
    await writeFile(path.join(repo, 'untracked.attrs'), '* filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'star-payload.dat'), 'keep-under-star\n', 'utf8')
    const backup2 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-untracked2')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup2 })).toBe(true)
    await backup2.cleanup()

    expect(await readFile(path.join(repo, 'star-payload.dat'), 'utf8')).toBe('keep-under-star\n')
  })

  it('handles tracked core.attributesFile forward (* filter=lfs) without data loss and protects LFS on reverse (deleted) transitions', async () => {
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await git(repo, ['config', 'core.attributesFile', 'config/my.attrs'])
    await mkdir(path.join(repo, 'config'), { recursive: true })
    await writeFile(path.join(repo, 'config', 'my.attrs'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v1\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    const ref = 'refs/orca/checkpoints/sta23419/transitions'
    await captureGitCheckpoint({ cwd: repo }, ref)

    // Unstaged `* filter=lfs` + capture B + edit code.ts -> rewinding to B must never silently revert code.ts to v1
    await writeFile(path.join(repo, 'config', 'my.attrs'), '* filter=lfs\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v2-under-star\n', 'utf8')
    const refStar = 'refs/orca/checkpoints/sta23419/transitions-star'
    await captureGitCheckpoint({ cwd: repo }, refStar)

    await writeFile(path.join(repo, 'code.ts'), 'v3-after-star\n', 'utf8')
    await writeFile(path.join(repo, 'untracked.raw'), 'keep-forward-star\n', 'utf8')
    const fwdBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-fwd')
    expect(await restoreGitCheckpoint({ cwd: repo }, refStar, { backup: fwdBackup })).toBe(true)
    await fwdBackup.cleanup()

    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v3-after-star\n')
    expect(await readFile(path.join(repo, 'untracked.raw'), 'utf8')).toBe('keep-forward-star\n')

    // Reverse transition (live deletes config/my.attrs and edits tracked asset.bin): asset.bin must NOT be overwritten with LFS pointer!
    await rm(path.join(repo, 'config', 'my.attrs'))
    await writeFile(path.join(repo, 'asset.bin'), 'real-lfs-v2-payload\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v3-reverse\n', 'utf8')
    const revBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-rev')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: revBackup })).toBe(true)
    await revBackup.cleanup()

    expect(await readFile(path.join(repo, 'config', 'my.attrs'), 'utf8')).toBe('*.bin filter=lfs\n')
    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'asset.bin'), 'utf8')).toBe('real-lfs-v2-payload\n')
    expect(await readFile(filterLogPath, 'utf8')).toBe('')
  })

  it('handles absolute core.attributesFile, unset XDG default inside worktree, subdir workspace, and no-backup path', async () => {
    const repo = await createTempRepo()
    await installMockLfsFilter(repo)
    await mkdir(path.join(repo, 'config'), { recursive: true })
    await mkdir(path.join(repo, 'packages', 'app'), { recursive: true })
    const absAttrs = path.join(repo, 'config', 'abs.attrs')
    await git(repo, ['config', 'core.attributesFile', absAttrs])
    await writeFile(absAttrs, '', 'utf8')
    await writeFile(path.join(repo, 'packages', 'app', 'index.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])

    const appCwd = path.join(repo, 'packages', 'app')
    const subRef = 'refs/orca/checkpoints/sta23419/subdir'
    await captureGitCheckpoint({ cwd: appCwd }, subRef)

    await writeFile(absAttrs, '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(appCwd, 'sub-payload.bin'), 'keep-subdir-abs\n', 'utf8')
    await writeFile(path.join(appCwd, 'drop.txt'), 'remove-subdir\n', 'utf8')

    expect(await restoreGitCheckpoint({ cwd: appCwd }, subRef)).toBe(true)
    expect(await readFile(path.join(appCwd, 'sub-payload.bin'), 'utf8')).toBe('keep-subdir-abs\n')
    expect(await pathExists(path.join(appCwd, 'drop.txt'))).toBe(false)

    // Unset core.attributesFile where XDG_CONFIG_HOME/git/attributes lives inside a dotfiles-style worktree
    const dotRepo = await createTempRepo()
    await installMockLfsFilter(dotRepo)
    await mkdir(path.join(dotRepo, '.config', 'git'), { recursive: true })
    await writeFile(path.join(dotRepo, '.config', 'git', 'attributes'), '', 'utf8')
    await git(dotRepo, ['add', '.'])
    await git(dotRepo, ['commit', '-m', 'init'])

    const dotRef = 'refs/orca/checkpoints/sta23419/dotfiles'
    const prevXdg = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = path.join(dotRepo, '.config')
    try {
      await captureGitCheckpoint({ cwd: dotRepo }, dotRef)
      await writeFile(
        path.join(dotRepo, '.config', 'git', 'attributes'),
        '*.bin filter=lfs\n',
        'utf8'
      )
      await writeFile(path.join(dotRepo, 'dot-payload.bin'), 'keep-dotfiles-lfs\n', 'utf8')
      await writeFile(path.join(dotRepo, 'drop.txt'), 'drop-dotfiles\n', 'utf8')

      const dotBackup = await RawWorkspaceBackup.create(
        path.join(dotRepo, '.git'),
        'sta23419-dotfiles'
      )
      expect(await restoreGitCheckpoint({ cwd: dotRepo }, dotRef, { backup: dotBackup })).toBe(true)
      await dotBackup.cleanup()

      expect(await readFile(path.join(dotRepo, 'dot-payload.bin'), 'utf8')).toBe(
        'keep-dotfiles-lfs\n'
      )
      expect(await pathExists(path.join(dotRepo, 'drop.txt'))).toBe(false)
    } finally {
      if (prevXdg === undefined) {
        delete process.env.XDG_CONFIG_HOME
      } else {
        process.env.XDG_CONFIG_HOME = prevXdg
      }
    }
  })

  it.skipIf(process.platform === 'win32')(
    'refuses restore when .git/info/attributes is a live or dangling symlink into the worktree, and preserves WSL core.attributesFile',
    async () => {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await mkdir(path.join(repo, 'config'), { recursive: true })
      await writeFile(path.join(repo, 'config', 'info.attrs'), '', 'utf8')
      await writeFile(path.join(repo, 'other.txt'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/sta23419/info-symlink'
      await captureGitCheckpoint({ cwd: repo }, ref)

      // Live symlink from .git/info/attributes into tracked worktree file
      await writeFile(path.join(repo, 'config', 'info.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'other.txt'), 'v2-live\n', 'utf8')
      const infoAttrsPath = path.join(repo, '.git', 'info', 'attributes')
      await rm(infoAttrsPath, { force: true })
      await symlink(path.join('..', '..', 'config', 'info.attrs'), infoAttrsPath)

      await expect(restoreGitCheckpoint({ cwd: repo }, ref)).rejects.toThrow(
        /\.git\/info\/attributes/i
      )
      expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v2-live\n')

      // Dangling symlink from .git/info/attributes pointing into worktree
      await rm(infoAttrsPath, { force: true })
      await symlink(path.join('..', '..', 'config', 'future.attrs'), infoAttrsPath)
      await expect(restoreGitCheckpoint({ cwd: repo }, ref)).rejects.toThrow(
        /\.git\/info\/attributes/i
      )
      expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v2-live\n')

      // External symlink from .git/info/attributes pointing outside the worktree is allowed
      const extDir = await mkdtemp(path.join(tmpdir(), 'orca-ext-attrs-'))
      cleanupDirs.push(extDir)
      const extAttrs = path.join(extDir, 'ext.attrs')
      await writeFile(extAttrs, '*.ext filter=lfs\n', 'utf8')
      await rm(infoAttrsPath, { force: true })
      await symlink(extAttrs, infoAttrsPath)
      await writeFile(path.join(repo, 'keep.ext'), 'keep-ext\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref)).toBe(true)
      expect(await readFile(path.join(repo, 'keep.ext'), 'utf8')).toBe('keep-ext\n')

      // WSL target with tracked relative core.attributesFile
      await rm(infoAttrsPath, { force: true })
      await git(repo, ['config', 'core.attributesFile', 'config/info.attrs'])
      await writeFile(path.join(repo, 'config', 'info.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'wsl-core.bin'), 'keep-wsl-core\n', 'utf8')
      await writeFile(path.join(repo, 'wsl-drop.txt'), 'drop-wsl-core\n', 'utf8')

      const wslBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-wsl')
      expect(
        await restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref, { backup: wslBackup })
      ).toBe(true)
      await wslBackup.cleanup()

      expect(await readFile(path.join(repo, 'wsl-core.bin'), 'utf8')).toBe('keep-wsl-core\n')
      expect(await pathExists(path.join(repo, 'wsl-drop.txt'))).toBe(false)

      // Unsafe Windows-aliasing WSL core.attributesFile path fails closed before mutation
      await git(repo, ['config', 'core.attributesFile', 'config/bad:attrs'])
      await writeFile(path.join(repo, 'other.txt'), 'v3-wsl-unsafe\n', 'utf8')
      await expect(restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref)).rejects.toThrow(
        /unsafe WSL core\.attributesFile/i
      )
      expect(await readFile(path.join(repo, 'other.txt'), 'utf8')).toBe('v3-wsl-unsafe\n')
    }
  )

  it('preserves tracked LFS payloads when core.attributesFile is gitignored or outside subdir cwdPrefix', async () => {
    // Case 1: gitignored core.attributesFile is never staged into checkpoint tree -> must fall back to live rules
    const repo = await createTempRepo()
    const { filterLogPath } = await installMockLfsFilter(repo)
    await writeFile(path.join(repo, '.gitignore'), 'local.attrs\n', 'utf8')
    await writeFile(path.join(repo, 'local.attrs'), '*.bin filter=lfs\n', 'utf8')
    await git(repo, ['config', 'core.attributesFile', 'local.attrs'])
    await writeFile(path.join(repo, 'asset.bin'), 'lfs-v1-bytes\n', 'utf8')
    await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'init'])
    await writeFile(filterLogPath, '', 'utf8')

    await writeFile(path.join(repo, 'asset.bin'), 'real-local-lfs-payload\n', 'utf8')
    const ref = 'refs/orca/checkpoints/sta23419/gitignored-core'
    await captureGitCheckpoint({ cwd: repo }, ref)

    await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
    const backup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23419-ignored')
    expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup })).toBe(true)
    await backup.cleanup()

    expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'asset.bin'), 'utf8')).toBe('real-local-lfs-payload\n')
    expect(await readFile(filterLogPath, 'utf8')).toBe('')

    // Case 2: subdirectory workspace where dirty tracked core.attributesFile lives outside cwdPrefix
    const subRepo = await createTempRepo()
    await installMockLfsFilter(subRepo)
    await mkdir(path.join(subRepo, 'config'), { recursive: true })
    await mkdir(path.join(subRepo, 'packages', 'app'), { recursive: true })
    await git(subRepo, ['config', 'core.attributesFile', 'config/abs.attrs'])
    await writeFile(path.join(subRepo, 'config', 'abs.attrs'), '', 'utf8')
    await writeFile(path.join(subRepo, 'packages', 'app', 'data.bin'), 'head-data\n', 'utf8')
    await writeFile(path.join(subRepo, 'packages', 'app', 'index.ts'), 'v1\n', 'utf8')
    await git(subRepo, ['add', '.'])
    await git(subRepo, ['commit', '-m', 'init'])

    const appCwd = path.join(subRepo, 'packages', 'app')
    await writeFile(path.join(subRepo, 'config', 'abs.attrs'), '*.bin filter=lfs\n', 'utf8')
    await writeFile(path.join(appCwd, 'data.bin'), 'dirty-lfs-outside-prefix\n', 'utf8')
    const subRef = 'refs/orca/checkpoints/sta23419/outside-prefix'
    await captureGitCheckpoint({ cwd: appCwd }, subRef)

    await writeFile(path.join(appCwd, 'index.ts'), 'v2\n', 'utf8')
    expect(await restoreGitCheckpoint({ cwd: appCwd }, subRef)).toBe(true)
    expect(await readFile(path.join(appCwd, 'index.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(appCwd, 'data.bin'), 'utf8')).toBe('dirty-lfs-outside-prefix\n')

    // Case 3: subdirectory workspace where committed root rule outside cwdPrefix is cleared before rewind
    await git(subRepo, ['add', 'config/abs.attrs'])
    await git(subRepo, ['commit', '-m', 'commit root lfs rule'])
    const revSubRef = 'refs/orca/checkpoints/sta23419/outside-prefix-reverse'
    await captureGitCheckpoint({ cwd: appCwd }, revSubRef)
    await writeFile(path.join(subRepo, 'config', 'abs.attrs'), '', 'utf8')
    await writeFile(path.join(appCwd, 'data.bin'), 'preserve-under-cleared-root-rule\n', 'utf8')
    await writeFile(path.join(appCwd, 'index.ts'), 'v3\n', 'utf8')
    expect(await restoreGitCheckpoint({ cwd: appCwd }, revSubRef)).toBe(true)
    expect(await readFile(path.join(appCwd, 'index.ts'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(appCwd, 'data.bin'), 'utf8')).toBe(
      'preserve-under-cleared-root-rule\n'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'supports core.attributesFile=/dev/null and detects intermediate in-worktree symlink hops',
    async () => {
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await git(repo, ['config', 'core.attributesFile', '/dev/null'])
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])

      const ref = 'refs/orca/checkpoints/sta23419/devnull-and-hops'
      await captureGitCheckpoint({ cwd: repo }, ref)

      // core.attributesFile=/dev/null (character device) must not fail rewind
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')
      await writeFile(path.join(repo, 'drop.txt'), 'remove\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref)).toBe(true)
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await pathExists(path.join(repo, 'drop.txt'))).toBe(false)

      // Intermediate in-worktree symlink hop: .git/info/attributes -> <repo>/attrs-link -> <extDir>/rules
      const extDir = await mkdtemp(path.join(tmpdir(), 'orca-hop-ext-'))
      cleanupDirs.push(extDir)
      const extRules = path.join(extDir, 'rules.attrs')
      await writeFile(extRules, '*.bin filter=lfs\n', 'utf8')
      await symlink(extRules, path.join(repo, 'attrs-link'))
      const infoAttrsPath = path.join(repo, '.git', 'info', 'attributes')
      await rm(infoAttrsPath, { force: true })
      await symlink(path.join('..', '..', 'attrs-link'), infoAttrsPath)
      await writeFile(path.join(repo, 'code.ts'), 'v3-hop\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: repo }, ref)).rejects.toThrow(
        /\.git\/info\/attributes/i
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v3-hop\n')

      // Intermediate in-worktree symlink hop for unset default XDG attributes file
      const dotRepo = await createTempRepo()
      await installMockLfsFilter(dotRepo)
      await mkdir(path.join(dotRepo, '.config', 'git'), { recursive: true })
      await writeFile(path.join(dotRepo, 'keep.txt'), 'v1\n', 'utf8')
      await git(dotRepo, ['add', '.'])
      await git(dotRepo, ['commit', '-m', 'init'])

      const dotRef = 'refs/orca/checkpoints/sta23419/xdg-hop'
      const prevXdg = process.env.XDG_CONFIG_HOME
      process.env.XDG_CONFIG_HOME = path.join(dotRepo, '.config')
      try {
        await captureGitCheckpoint({ cwd: dotRepo }, dotRef)
        await symlink(extRules, path.join(dotRepo, '.config', 'git', 'attributes'))
        await writeFile(path.join(dotRepo, 'hop-payload.bin'), 'keep-via-xdg-hop\n', 'utf8')
        await writeFile(path.join(dotRepo, 'drop.txt'), 'drop-hop\n', 'utf8')

        const dotBackup = await RawWorkspaceBackup.create(
          path.join(dotRepo, '.git'),
          'sta23419-xdg-hop'
        )
        expect(await restoreGitCheckpoint({ cwd: dotRepo }, dotRef, { backup: dotBackup })).toBe(
          true
        )
        await dotBackup.cleanup()

        expect(await readFile(path.join(dotRepo, 'hop-payload.bin'), 'utf8')).toBe(
          'keep-via-xdg-hop\n'
        )
        expect(await pathExists(path.join(dotRepo, 'drop.txt'))).toBe(false)
      } finally {
        if (prevXdg === undefined) {
          delete process.env.XDG_CONFIG_HOME
        } else {
          process.env.XDG_CONFIG_HOME = prevXdg
        }
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'pre-seeds submodule core.attributesFile and info/attributes guards before superproject mutates disk',
    async () => {
      const subOrigin = await createTempRepo()
      await writeFile(path.join(subOrigin, 'lib.ts'), 'sub-v1\n', 'utf8')
      await git(subOrigin, ['add', '.'])
      await git(subOrigin, ['commit', '-m', 'sub init'])

      const superRepo = await createTempRepo()
      await installMockLfsFilter(superRepo)
      await mkdir(path.join(superRepo, 'config'), { recursive: true })
      await writeFile(path.join(superRepo, 'config', 'my.attrs'), '', 'utf8')
      await writeFile(path.join(superRepo, 'root.txt'), 'v1\n', 'utf8')
      await git(superRepo, [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        subOrigin,
        'sub'
      ])
      await git(superRepo, ['add', '.'])
      await git(superRepo, ['commit', '-m', 'super init'])

      const subDir = path.join(superRepo, 'sub')
      await installMockLfsFilter(subDir)
      await git(subDir, [
        'config',
        'core.attributesFile',
        path.join(superRepo, 'config', 'my.attrs')
      ])

      const ref = 'refs/orca/checkpoints/sta23419/submodule-shared-attrs'
      await captureGitCheckpoint({ cwd: superRepo }, ref)

      // Superproject updates tracked config/my.attrs; submodule creates untracked payload.bin
      await writeFile(path.join(superRepo, 'config', 'my.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(subDir, 'payload.bin'), 'sole-copy-submodule-lfs\n', 'utf8')
      await writeFile(path.join(subDir, 'drop.txt'), 'remove-sub\n', 'utf8')

      const backup = await RawWorkspaceBackup.create(
        path.join(superRepo, '.git'),
        'sta23419-submodule'
      )
      expect(await restoreGitCheckpoint({ cwd: superRepo }, ref, { backup })).toBe(true)
      await backup.cleanup()

      expect(await readFile(path.join(superRepo, 'config', 'my.attrs'), 'utf8')).toBe('')
      expect(await readFile(path.join(subDir, 'payload.bin'), 'utf8')).toBe(
        'sole-copy-submodule-lfs\n'
      )
      expect(await pathExists(path.join(subDir, 'drop.txt'))).toBe(false)

      // Submodule .git/info/attributes pointing into superproject worktree refuses BEFORE superproject mutates disk
      await writeFile(path.join(superRepo, 'root.txt'), 'v2-must-not-mutate\n', 'utf8')
      const subCommonDir = await git(subDir, ['rev-parse', '--git-common-dir'])
      const subInfoAttrs = path.resolve(subDir, subCommonDir, 'info', 'attributes')
      await mkdir(path.dirname(subInfoAttrs), { recursive: true })
      await rm(subInfoAttrs, { force: true })
      await symlink(path.join(superRepo, 'config', 'my.attrs'), subInfoAttrs)

      await expect(restoreGitCheckpoint({ cwd: superRepo }, ref)).rejects.toThrow(
        /\.git\/info\/attributes/i
      )
      expect(await readFile(path.join(superRepo, 'root.txt'), 'utf8')).toBe('v2-must-not-mutate\n')

      // Reverse transition in submodule: superproject tracked config/my.attrs had *.bin filter=lfs at checkpoint, then was emptied
      await rm(subInfoAttrs, { force: true })
      await writeFile(path.join(superRepo, 'config', 'my.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(subDir, 'asset.bin'), 'sub-lfs-v1\n', 'utf8')
      await git(subDir, ['add', 'asset.bin'])
      await git(subDir, ['commit', '-m', 'add lfs asset'])
      await git(superRepo, ['add', 'config/my.attrs', 'sub'])
      await git(superRepo, ['commit', '-m', 'track lfs rule and sub'])

      const revRef = 'refs/orca/checkpoints/sta23419/submodule-reverse'
      await writeFile(path.join(subDir, 'asset.bin'), 'dirty-sub-lfs-payload\n', 'utf8')
      await captureGitCheckpoint({ cwd: superRepo }, revRef)

      await writeFile(path.join(superRepo, 'config', 'my.attrs'), '', 'utf8')
      await writeFile(path.join(subDir, 'lib.ts'), 'sub-v2\n', 'utf8')
      const revBackup = await RawWorkspaceBackup.create(
        path.join(superRepo, '.git'),
        'sta23419-sub-rev'
      )
      expect(await restoreGitCheckpoint({ cwd: superRepo }, revRef, { backup: revBackup })).toBe(
        true
      )
      await revBackup.cleanup()

      expect(await readFile(path.join(superRepo, 'config', 'my.attrs'), 'utf8')).toBe(
        '*.bin filter=lfs\n'
      )
      expect(await readFile(path.join(subDir, 'lib.ts'), 'utf8')).toBe('sub-v1\n')
      expect(await readFile(path.join(subDir, 'asset.bin'), 'utf8')).toBe('dirty-sub-lfs-payload\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'allows embedded submodule .git directories and symlinked .git directories while guarding worktree escapes',
    async () => {
      // Case 1: submodule with embedded .git directory (cloned before `git submodule add`, not absorbed into .git/modules)
      const subOrigin = await createTempRepo()
      await writeFile(path.join(subOrigin, 'lib.ts'), 'v1\n', 'utf8')
      await git(subOrigin, ['add', '.'])
      await git(subOrigin, ['commit', '-m', 'sub init'])

      const superRepo = await createTempRepo()
      await installMockLfsFilter(superRepo)
      await writeFile(path.join(superRepo, 'root.txt'), 'v1\n', 'utf8')
      await mkdir(path.join(superRepo, 'vendor'), { recursive: true })
      await git(superRepo, ['clone', subOrigin, 'vendor/lib'])
      await git(superRepo, [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        subOrigin,
        'vendor/lib'
      ])
      await git(superRepo, ['add', '.'])
      await git(superRepo, ['commit', '-m', 'super with embedded sub gitdir'])

      const embeddedSub = path.join(superRepo, 'vendor', 'lib')
      await installMockLfsFilter(embeddedSub)
      const subRef = 'refs/orca/checkpoints/sta23419/embedded-sub'
      await captureGitCheckpoint({ cwd: superRepo }, subRef)

      await writeFile(path.join(embeddedSub, 'lib.ts'), 'v2\n', 'utf8')
      await writeFile(path.join(superRepo, 'root.txt'), 'v2\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: superRepo }, subRef)).toBe(true)
      expect(await readFile(path.join(embeddedSub, 'lib.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(path.join(superRepo, 'root.txt'), 'utf8')).toBe('v1\n')

      // Case 2: repo whose `.git` is a symlink to an external directory
      const symRepo = await createTempRepo()
      const extGitParent = await mkdtemp(path.join(tmpdir(), 'orca-ext-gitdir-'))
      cleanupDirs.push(extGitParent)
      const extGitDir = path.join(extGitParent, 'repo.git')
      await writeFile(path.join(symRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(symRepo, ['add', '.'])
      await git(symRepo, ['commit', '-m', 'init'])
      await installMockLfsFilter(symRepo)
      await execFileAsync('mv', [path.join(symRepo, '.git'), extGitDir])
      await symlink(extGitDir, path.join(symRepo, '.git'))

      const symRef = 'refs/orca/checkpoints/sta23419/symlink-gitdir'
      await captureGitCheckpoint({ cwd: symRepo }, symRef)
      await writeFile(path.join(symRepo, 'code.ts'), 'v2\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: symRepo }, symRef)).toBe(true)
      expect(await readFile(path.join(symRepo, 'code.ts'), 'utf8')).toBe('v1\n')

      // External symlinked .git whose info/attributes points back into the worktree is still refused
      await writeFile(path.join(symRepo, 'code.ts'), 'v3-guarded\n', 'utf8')
      await writeFile(path.join(symRepo, 'tracked.attrs'), '*.bin filter=lfs\n', 'utf8')
      const extInfoAttrs = path.join(extGitDir, 'info', 'attributes')
      await rm(extInfoAttrs, { force: true })
      await symlink(path.join(symRepo, 'tracked.attrs'), extInfoAttrs)
      await expect(restoreGitCheckpoint({ cwd: symRepo }, symRef)).rejects.toThrow(
        /\.git\/info\/attributes/i
      )
      expect(await readFile(path.join(symRepo, 'code.ts'), 'utf8')).toBe('v3-guarded\n')

      // Case 3: POSIX filename with literal backslash in core.attributesFile is not split on `\`
      const bsRepo = await createTempRepo()
      await installMockLfsFilter(bsRepo)
      await mkdir(path.join(bsRepo, 'config'), { recursive: true })
      await writeFile(path.join(bsRepo, 'config', 'live\\set.attrs'), '', 'utf8')
      await git(bsRepo, ['config', 'core.attributesFile', 'config/live\\set.attrs'])
      await git(bsRepo, ['add', '.'])
      await git(bsRepo, ['commit', '-m', 'init backslash attrs'])

      const bsRef = 'refs/orca/checkpoints/sta23419/posix-backslash'
      await captureGitCheckpoint({ cwd: bsRepo }, bsRef)
      await writeFile(path.join(bsRepo, 'config', 'live\\set.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(bsRepo, 'bs-payload.bin'), 'keep-backslash-attrs\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: bsRepo }, bsRef)).toBe(true)
      expect(await readFile(path.join(bsRepo, 'bs-payload.bin'), 'utf8')).toBe(
        'keep-backslash-attrs\n'
      )
    }
  )
})
