import { execFile } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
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
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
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
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-symlink-attrs-'))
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

describe('git-checkpoint symlinked core.attributesFile rewind safety (STA-23486)', () => {
  it.skipIf(process.platform === 'win32')(
    'preserves edited tracked LFS payload when symlinked core.attributesFile is retargeted, dangling, or replaced',
    async () => {
      // Case 1: retargeted symlink attrs-link -> rules-empty.attrs (was rules-lfs.attrs at capture)
      const repo = await createTempRepo()
      const { filterLogPath } = await installMockLfsFilter(repo)
      await git(repo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(repo, 'rules-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'rules-empty.attrs'), '', 'utf8')
      await symlink('rules-lfs.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'initial-lfs-payload-v1\n', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init'])
      expect((await readFile(filterLogPath, 'utf8')).trim().length).toBeGreaterThan(0)
      await writeFile(filterLogPath, '', 'utf8')

      const ref = 'refs/orca/checkpoints/sta23486/retargeted'
      await captureGitCheckpoint({ cwd: repo }, ref)

      await rm(path.join(repo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-worktree-payload-v2', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

      const backup1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23486-retarget')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup1 })).toBe(true)
      await backup1.cleanup()

      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-worktree-payload-v2'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readlink(path.join(repo, 'attrs-link'))).toBe('rules-lfs.attrs')
      expect(await readFile(filterLogPath, 'utf8')).toBe('')
      expect(await listTempRestoreFiles(path.join(repo, '.git'))).toEqual([])

      // Case 2: dangling live symlink whose checkpoint target had LFS rules
      await rm(path.join(repo, 'attrs-link'))
      await symlink('does-not-exist.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-dangling-payload-v3', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v3\n', 'utf8')

      const backup2 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23486-dangling')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref, { backup: backup2 })).toBe(true)
      await backup2.cleanup()

      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-dangling-payload-v3'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readlink(path.join(repo, 'attrs-link'))).toBe('rules-lfs.attrs')

      // Case 3: regular file at capture replaced by symlink to empty rules after capture
      const regRepo = await createTempRepo()
      await installMockLfsFilter(regRepo)
      await git(regRepo, ['config', 'core.attributesFile', 'attrs'])
      await writeFile(path.join(regRepo, 'attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(regRepo, 'rules-empty.attrs'), '', 'utf8')
      await writeFile(path.join(regRepo, 'model.bin'), 'initial-reg-v1\n', 'utf8')
      await writeFile(path.join(regRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(regRepo, ['add', '.'])
      await git(regRepo, ['commit', '-m', 'init'])

      const regRef = 'refs/orca/checkpoints/sta23486/reg-to-symlink'
      await captureGitCheckpoint({ cwd: regRepo }, regRef)

      await rm(path.join(regRepo, 'attrs'))
      await symlink('rules-empty.attrs', path.join(regRepo, 'attrs'))
      await writeFile(path.join(regRepo, 'model.bin'), 'edited-reg-to-symlink-v2', 'utf8')
      await writeFile(path.join(regRepo, 'code.ts'), 'v2\n', 'utf8')

      const backup3 = await RawWorkspaceBackup.create(path.join(regRepo, '.git'), 'sta23486-reg')
      expect(await restoreGitCheckpoint({ cwd: regRepo }, regRef, { backup: backup3 })).toBe(true)
      await backup3.cleanup()

      expect(await readFile(path.join(regRepo, 'model.bin'), 'utf8')).toBe(
        'edited-reg-to-symlink-v2'
      )
      expect(await readFile(path.join(regRepo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect((await lstat(path.join(regRepo, 'attrs'))).isFile()).toBe(true)
      expect(await readFile(path.join(regRepo, 'attrs'), 'utf8')).toBe('*.bin filter=lfs\n')

      // Case 4: checkpoint symlink target has `* filter=lfs` and live symlink is retargeted to `model.bin` itself
      const starRepo = await createTempRepo()
      await installMockLfsFilter(starRepo)
      await git(starRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(
        path.join(starRepo, 'rules-star.attrs'),
        '* filter=lfs\nrules-star.attrs -filter\n',
        'utf8'
      )
      await symlink('rules-star.attrs', path.join(starRepo, 'attrs-link'))
      await writeFile(path.join(starRepo, 'model.bin'), 'star-v1\n', 'utf8')
      await git(starRepo, ['add', '.'])
      await git(starRepo, ['commit', '-m', 'init star'])

      const starRef = 'refs/orca/checkpoints/sta23486/star-retarget'
      await captureGitCheckpoint({ cwd: starRepo }, starRef)

      await rm(path.join(starRepo, 'attrs-link'))
      await symlink('model.bin', path.join(starRepo, 'attrs-link'))
      await writeFile(path.join(starRepo, 'model.bin'), 'precious-star-payload-v2', 'utf8')

      const backup4 = await RawWorkspaceBackup.create(path.join(starRepo, '.git'), 'sta23486-star')
      expect(await restoreGitCheckpoint({ cwd: starRepo }, starRef, { backup: backup4 })).toBe(true)
      await backup4.cleanup()

      expect(await readFile(path.join(starRepo, 'model.bin'), 'utf8')).toBe(
        'precious-star-payload-v2'
      )
      expect(await readlink(path.join(starRepo, 'attrs-link'))).toBe('rules-star.attrs')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'handles parent-directory symlinks, chained symlinks, external symlinks, and reverse direction safely',
    async () => {
      // Case 1: symlinked parent directory (dir-link/attrs retargeted from old-dir to new-dir)
      const dirRepo = await createTempRepo()
      await installMockLfsFilter(dirRepo)
      await mkdir(path.join(dirRepo, 'old-dir'), { recursive: true })
      await mkdir(path.join(dirRepo, 'new-dir'), { recursive: true })
      await writeFile(path.join(dirRepo, 'old-dir', 'attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(dirRepo, 'new-dir', 'attrs'), '', 'utf8')
      await symlink('old-dir', path.join(dirRepo, 'dir-link'))
      await git(dirRepo, ['config', 'core.attributesFile', 'dir-link/attrs'])
      await writeFile(path.join(dirRepo, 'model.bin'), 'dir-v1\n', 'utf8')
      await writeFile(path.join(dirRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(dirRepo, ['add', '.'])
      await git(dirRepo, ['commit', '-m', 'init dir-link'])

      const dirRef = 'refs/orca/checkpoints/sta23486/dir-link'
      await captureGitCheckpoint({ cwd: dirRepo }, dirRef)

      await rm(path.join(dirRepo, 'dir-link'))
      await symlink('new-dir', path.join(dirRepo, 'dir-link'))
      await writeFile(path.join(dirRepo, 'model.bin'), 'edited-dir-link-payload', 'utf8')
      await writeFile(path.join(dirRepo, 'code.ts'), 'v2\n', 'utf8')

      const dirBackup = await RawWorkspaceBackup.create(
        path.join(dirRepo, '.git'),
        'sta23486-dirlink'
      )
      expect(await restoreGitCheckpoint({ cwd: dirRepo }, dirRef, { backup: dirBackup })).toBe(true)
      await dirBackup.cleanup()

      expect(await readFile(path.join(dirRepo, 'model.bin'), 'utf8')).toBe(
        'edited-dir-link-payload'
      )
      expect(await readFile(path.join(dirRepo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readlink(path.join(dirRepo, 'dir-link'))).toBe('old-dir')

      // Case 2: chained symlinks in checkpoint + external symlink into worktree + external dir symlink into worktree
      const chainRepo = await createTempRepo()
      await installMockLfsFilter(chainRepo)
      const extDir = await mkdtemp(path.join(tmpdir(), 'orca-sta23486-ext-'))
      cleanupDirs.push(extDir)
      const extLink = path.join(extDir, 'ext-link')
      await writeFile(path.join(chainRepo, 'rules-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(chainRepo, 'rules-empty.attrs'), '', 'utf8')
      await symlink('rules-lfs.attrs', path.join(chainRepo, 'mid-link'))
      await symlink('mid-link', path.join(chainRepo, 'attrs-link'))
      await symlink(path.join(chainRepo, 'attrs-link'), extLink)
      await git(chainRepo, ['config', 'core.attributesFile', extLink])
      await writeFile(path.join(chainRepo, 'model.bin'), 'chain-v1\n', 'utf8')
      await writeFile(path.join(chainRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(chainRepo, ['add', '.'])
      await git(chainRepo, ['commit', '-m', 'init chain'])

      const chainRef = 'refs/orca/checkpoints/sta23486/chain-ext'
      await captureGitCheckpoint({ cwd: chainRepo }, chainRef)

      await rm(path.join(chainRepo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(chainRepo, 'attrs-link'))
      await writeFile(path.join(chainRepo, 'model.bin'), 'edited-chain-ext-payload', 'utf8')
      await writeFile(path.join(chainRepo, 'code.ts'), 'v2\n', 'utf8')

      const chainBackup = await RawWorkspaceBackup.create(
        path.join(chainRepo, '.git'),
        'sta23486-chain'
      )
      expect(
        await restoreGitCheckpoint({ cwd: chainRepo }, chainRef, { backup: chainBackup })
      ).toBe(true)
      await chainBackup.cleanup()

      expect(await readFile(path.join(chainRepo, 'model.bin'), 'utf8')).toBe(
        'edited-chain-ext-payload'
      )
      expect(await readFile(path.join(chainRepo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readlink(path.join(chainRepo, 'attrs-link'))).toBe('mid-link')

      // External dir symlink (/tmp/ext-dir/attrs-link where /tmp/ext-dir -> <repo>)
      const extDirLink = path.join(extDir, 'ext-repo-dir')
      await symlink(chainRepo, extDirLink)
      await git(chainRepo, ['config', 'core.attributesFile', path.join(extDirLink, 'attrs-link')])
      await rm(path.join(chainRepo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(chainRepo, 'attrs-link'))
      await writeFile(path.join(chainRepo, 'model.bin'), 'edited-ext-dir-payload', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: chainRepo }, chainRef)).toBe(true)
      expect(await readFile(path.join(chainRepo, 'model.bin'), 'utf8')).toBe(
        'edited-ext-dir-payload'
      )

      // Case 3: reverse direction (live symlink protects untracked payload.bin while checkpoint symlink points to empty rules)
      const revRepo = await createTempRepo()
      await installMockLfsFilter(revRepo)
      await writeFile(path.join(revRepo, 'rules-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(revRepo, 'rules-empty.attrs'), '', 'utf8')
      await symlink('rules-empty.attrs', path.join(revRepo, 'attrs-link'))
      await git(revRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(revRepo, 'code.ts'), 'v1\n', 'utf8')
      await git(revRepo, ['add', '.'])
      await git(revRepo, ['commit', '-m', 'init rev'])

      const revRef = 'refs/orca/checkpoints/sta23486/live-protects-untracked'
      await captureGitCheckpoint({ cwd: revRepo }, revRef)

      await rm(path.join(revRepo, 'attrs-link'))
      await symlink('rules-lfs.attrs', path.join(revRepo, 'attrs-link'))
      await writeFile(path.join(revRepo, 'payload.bin'), 'untracked-live-symlink-lfs', 'utf8')
      await writeFile(path.join(revRepo, 'drop.txt'), 'remove-me\n', 'utf8')

      const revBackup = await RawWorkspaceBackup.create(path.join(revRepo, '.git'), 'sta23486-rev')
      expect(await restoreGitCheckpoint({ cwd: revRepo }, revRef, { backup: revBackup })).toBe(true)
      await revBackup.cleanup()

      expect(await readFile(path.join(revRepo, 'payload.bin'), 'utf8')).toBe(
        'untracked-live-symlink-lfs'
      )
      expect(await pathExists(path.join(revRepo, 'drop.txt'))).toBe(false)
      expect(await readlink(path.join(revRepo, 'attrs-link'))).toBe('rules-empty.attrs')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'follows checkpoint symlinks escaping to external files, re-entering worktree, or targeting gitignored files, and fails closed on loops and submodule boundaries',
    async () => {
      // Case 1: checkpoint symlink escapes to external regular attributes file (../external-lfs.attrs)
      const parentDir = await mkdtemp(path.join(tmpdir(), 'orca-sta23486-escape-'))
      cleanupDirs.push(parentDir)
      const extAttrs = path.join(parentDir, 'external-lfs.attrs')
      await writeFile(extAttrs, '*.bin filter=lfs\n', 'utf8')
      const repo = path.join(parentDir, 'repo')
      await mkdir(repo, { recursive: true })
      await git(repo, ['init', '-b', 'main'])
      await installMockLfsFilter(repo)
      await writeFile(path.join(repo, 'rules-empty.attrs'), '', 'utf8')
      await writeFile(path.join(repo, 'reentry-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await symlink(path.join('..', 'external-lfs.attrs'), path.join(repo, 'attrs-link'))
      await git(repo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(repo, 'model.bin'), 'ext-escape-v1\n', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init ext escape'])

      const extRef = 'refs/orca/checkpoints/sta23486/ext-escape'
      await captureGitCheckpoint({ cwd: repo }, extRef)

      await rm(path.join(repo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-ext-escape-payload', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

      const extBackup = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23486-ext')
      expect(await restoreGitCheckpoint({ cwd: repo }, extRef, { backup: extBackup })).toBe(true)
      await extBackup.cleanup()

      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe('edited-ext-escape-payload')
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')

      // Case 1b: checkpoint symlink bounces through external symlink back into worktree (reads historical blob, ignores live edit)
      const extBounce = path.join(parentDir, 'ext-bounce')
      await symlink(path.join(repo, 'reentry-lfs.attrs'), extBounce)
      await rm(path.join(repo, 'attrs-link'))
      await symlink(extBounce, path.join(repo, 'attrs-link'))
      await git(repo, ['add', 'attrs-link'])
      await git(repo, ['commit', '-m', 'bounce through external symlink'])

      const bounceRef = 'refs/orca/checkpoints/sta23486/ext-bounce'
      await captureGitCheckpoint({ cwd: repo }, bounceRef)

      await writeFile(path.join(repo, 'reentry-lfs.attrs'), '', 'utf8')
      await rm(path.join(repo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-bounce-payload', 'utf8')

      expect(await restoreGitCheckpoint({ cwd: repo }, bounceRef)).toBe(true)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe('edited-bounce-payload')
      expect(await readFile(path.join(repo, 'reentry-lfs.attrs'), 'utf8')).toBe(
        '*.bin filter=lfs\n'
      )

      // Case 2: checkpoint symlink points to gitignored local attributes file
      await writeFile(path.join(repo, '.gitignore'), 'ignored-lfs.attrs\n', 'utf8')
      await writeFile(path.join(repo, 'ignored-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await rm(path.join(repo, 'attrs-link'))
      await symlink('ignored-lfs.attrs', path.join(repo, 'attrs-link'))
      await git(repo, ['add', '.gitignore', 'attrs-link'])
      await git(repo, ['commit', '-m', 'point attrs-link to gitignored file'])

      const ignRef = 'refs/orca/checkpoints/sta23486/ignored-target'
      await captureGitCheckpoint({ cwd: repo }, ignRef)

      await rm(path.join(repo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(repo, 'attrs-link'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-ignored-target-payload', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v2-ign\n', 'utf8')

      expect(await restoreGitCheckpoint({ cwd: repo }, ignRef)).toBe(true)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-ignored-target-payload'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')

      // Case 3: symlink loop in checkpoint (a -> b, b -> a), retargeted to rules-empty.attrs live -> fails closed before mutation
      const loopRepo = await createTempRepo()
      await installMockLfsFilter(loopRepo)
      await writeFile(path.join(loopRepo, 'rules-empty.attrs'), '', 'utf8')
      await writeFile(path.join(loopRepo, 'code.ts'), 'v1\n', 'utf8')
      await symlink('b', path.join(loopRepo, 'a'))
      await symlink('a', path.join(loopRepo, 'b'))
      await git(loopRepo, ['config', 'core.attributesFile', 'a'])
      await git(loopRepo, ['add', '.'])
      await git(loopRepo, ['commit', '-m', 'init loop'])

      const loopRef = 'refs/orca/checkpoints/sta23486/loop'
      await captureGitCheckpoint({ cwd: loopRepo }, loopRef)

      await rm(path.join(loopRepo, 'a'))
      await symlink('rules-empty.attrs', path.join(loopRepo, 'a'))
      await writeFile(path.join(loopRepo, 'code.ts'), 'v2-must-not-mutate\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: loopRepo }, loopRef)).rejects.toThrow(
        /too many symbolic links/i
      )
      expect(await readFile(path.join(loopRepo, 'code.ts'), 'utf8')).toBe('v2-must-not-mutate\n')
      expect(await listTempRestoreFiles(path.join(loopRepo, '.git'))).toEqual([])

      // Case 4: historical core.attributesFile traverses a submodule gitlink (160000) -> fails closed before mutation
      const subOrigin = await createTempRepo()
      await writeFile(path.join(subOrigin, 'rules.attrs'), '*.bin filter=lfs\n', 'utf8')
      await git(subOrigin, ['add', '.'])
      await git(subOrigin, ['commit', '-m', 'sub init'])

      const superRepo = await createTempRepo()
      await installMockLfsFilter(superRepo)
      await writeFile(path.join(superRepo, 'root.txt'), 'v1\n', 'utf8')
      await writeFile(path.join(superRepo, 'rules-empty.attrs'), '', 'utf8')
      await git(superRepo, [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        subOrigin,
        'sub'
      ])
      await symlink('sub/rules.attrs', path.join(superRepo, 'attrs-link'))
      await git(superRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await git(superRepo, ['add', '.'])
      await git(superRepo, ['commit', '-m', 'super with symlink into submodule'])

      const subBoundaryRef = 'refs/orca/checkpoints/sta23486/sub-boundary'
      await captureGitCheckpoint({ cwd: superRepo }, subBoundaryRef)

      await rm(path.join(superRepo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(superRepo, 'attrs-link'))
      await writeFile(path.join(superRepo, 'root.txt'), 'v2-sub-boundary\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: superRepo }, subBoundaryRef)).rejects.toThrow(
        /submodule boundary/i
      )
      expect(await readFile(path.join(superRepo, 'root.txt'), 'utf8')).toBe('v2-sub-boundary\n')

      // Case 5: submodule historical symlink escapes into superproject mutable worktree -> fails closed before superproject mutates disk
      await rm(path.join(superRepo, 'attrs-link'))
      await git(superRepo, ['config', '--unset', 'core.attributesFile'])
      await writeFile(path.join(superRepo, 'root.txt'), 'v1\n', 'utf8')
      const subDir = path.join(superRepo, 'sub')
      await installMockLfsFilter(subDir)
      await writeFile(path.join(subDir, 'sub-empty.attrs'), '', 'utf8')
      await symlink(path.join('..', 'rules-empty.attrs'), path.join(subDir, 'sub-attrs-link'))
      await git(subDir, ['config', 'core.attributesFile', 'sub-attrs-link'])
      await git(subDir, ['add', 'sub-empty.attrs', 'sub-attrs-link'])
      await git(subDir, ['commit', '-m', 'sub symlink into super'])
      await git(superRepo, ['add', '-A'])
      await git(superRepo, ['commit', '-m', 'update sub'])

      const subEscapeRef = 'refs/orca/checkpoints/sta23486/sub-escape-super'
      await captureGitCheckpoint({ cwd: superRepo }, subEscapeRef)

      await rm(path.join(subDir, 'sub-attrs-link'))
      await symlink('sub-empty.attrs', path.join(subDir, 'sub-attrs-link'))
      await writeFile(path.join(superRepo, 'root.txt'), 'v2-must-not-mutate-super\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: superRepo }, subEscapeRef)).rejects.toThrow(
        /another mutable worktree/i
      )
      expect(await readFile(path.join(superRepo, 'root.txt'), 'utf8')).toBe(
        'v2-must-not-mutate-super\n'
      )
      expect(await listTempRestoreFiles(path.join(superRepo, '.git'))).toEqual([])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'preserves historical protection across gitignored symlinks to tracked files, fails closed on check-ignore errors, and handles .git symlink escapes',
    async () => {
      // Case 1: gitignored entry symlink my.attrs -> config/lfs.attrs, AND .gitignore loses my.attrs after capture
      const repo = await createTempRepo()
      await installMockLfsFilter(repo)
      await mkdir(path.join(repo, 'config'), { recursive: true })
      await writeFile(path.join(repo, '.gitignore'), 'my.attrs\nignored-mid\ncache/\n', 'utf8')
      await writeFile(path.join(repo, 'config', 'lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(repo, 'rules-empty.attrs'), '', 'utf8')
      await symlink('config/lfs.attrs', path.join(repo, 'my.attrs'))
      await git(repo, ['config', 'core.attributesFile', 'my.attrs'])
      await writeFile(path.join(repo, 'model.bin'), 'ignored-entry-v1\n', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v1\n', 'utf8')
      await git(repo, ['add', '.'])
      await git(repo, ['commit', '-m', 'init ignored entry symlink'])

      const ref1 = 'refs/orca/checkpoints/sta23486/ignored-entry-symlink'
      await captureGitCheckpoint({ cwd: repo }, ref1)

      await writeFile(path.join(repo, '.gitignore'), 'ignored-mid\ncache/\n', 'utf8')
      await writeFile(path.join(repo, 'config', 'lfs.attrs'), '', 'utf8')
      await writeFile(path.join(repo, 'model.bin'), 'edited-ignored-entry-payload', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v2\n', 'utf8')

      const backup1 = await RawWorkspaceBackup.create(path.join(repo, '.git'), 'sta23486-ign-entry')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref1, { backup: backup1 })).toBe(true)
      await backup1.cleanup()

      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-ignored-entry-payload'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(path.join(repo, 'config', 'lfs.attrs'), 'utf8')).toBe(
        '*.bin filter=lfs\n'
      )

      // Case 1b: untracked empty directory in core.attributesFile path (empty-dir/../config/lfs.attrs)
      await mkdir(path.join(repo, 'empty-dir'), { recursive: true })
      await git(repo, ['config', 'core.attributesFile', 'empty-dir/../config/lfs.attrs'])
      const ref1b = 'refs/orca/checkpoints/sta23486/untracked-empty-dir-dotdot'
      await captureGitCheckpoint({ cwd: repo }, ref1b)

      await writeFile(path.join(repo, 'config', 'lfs.attrs'), '', 'utf8')
      await writeFile(path.join(repo, 'model.bin'), 'edited-empty-dir-dotdot-payload', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: repo }, ref1b)).toBe(true)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-empty-dir-dotdot-payload'
      )
      expect(await readFile(path.join(repo, 'config', 'lfs.attrs'), 'utf8')).toBe(
        '*.bin filter=lfs\n'
      )

      // Case 2: tracked symlink -> gitignored symlink -> tracked file (emptied live)
      await symlink('config/lfs.attrs', path.join(repo, 'ignored-mid'))
      await symlink('ignored-mid', path.join(repo, 'tracked-entry'))
      await git(repo, ['config', 'core.attributesFile', 'tracked-entry'])
      await git(repo, ['add', 'tracked-entry'])
      await git(repo, ['commit', '-m', 'track symlink to ignored symlink'])

      const ref2 = 'refs/orca/checkpoints/sta23486/tracked-ignored-tracked'
      await captureGitCheckpoint({ cwd: repo }, ref2)

      await writeFile(path.join(repo, 'config', 'lfs.attrs'), '', 'utf8')
      await writeFile(path.join(repo, 'model.bin'), 'edited-mid-ignored-payload', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v3\n', 'utf8')

      expect(await restoreGitCheckpoint({ cwd: repo }, ref2)).toBe(true)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'edited-mid-ignored-payload'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v1\n')
      expect(await readFile(path.join(repo, 'config', 'lfs.attrs'), 'utf8')).toBe(
        '*.bin filter=lfs\n'
      )

      // Case 3: check-ignore failure (cache/ replaced by symlink -> "beyond a symbolic link") fails closed before mutation
      await mkdir(path.join(repo, 'cache'), { recursive: true })
      await writeFile(path.join(repo, 'cache', 'lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await rm(path.join(repo, 'tracked-entry'))
      await symlink('cache/lfs.attrs', path.join(repo, 'tracked-entry'))
      await git(repo, ['add', 'tracked-entry'])
      await git(repo, ['commit', '-m', 'point tracked-entry into ignored cache dir'])

      const ref3 = 'refs/orca/checkpoints/sta23486/cache-symlink-fail-closed'
      await captureGitCheckpoint({ cwd: repo }, ref3)

      const otherDir = path.join(repo, 'other-dir')
      await mkdir(otherDir, { recursive: true })
      await rm(path.join(repo, 'cache'), { recursive: true, force: true })
      await symlink('other-dir', path.join(repo, 'cache'))
      await rm(path.join(repo, 'tracked-entry'))
      await symlink('rules-empty.attrs', path.join(repo, 'tracked-entry'))
      await writeFile(
        path.join(repo, 'model.bin'),
        'must-not-overwrite-on-check-ignore-err',
        'utf8'
      )
      await writeFile(path.join(repo, 'code.ts'), 'v4-must-not-mutate\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: repo }, ref3)).rejects.toThrow(/symbolic link/i)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe(
        'must-not-overwrite-on-check-ignore-err'
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v4-must-not-mutate\n')

      // Case 4: historical symlink into .git/custom-attrs works without looping and preserves LFS
      await rm(path.join(repo, 'cache'), { force: true })
      await rm(otherDir, { recursive: true, force: true })
      await writeFile(path.join(repo, '.git', 'custom-attrs'), '*.bin filter=lfs\n', 'utf8')
      await rm(path.join(repo, 'tracked-entry'))
      await symlink('.git/custom-attrs', path.join(repo, 'tracked-entry'))
      await git(repo, ['add', 'tracked-entry'])
      await git(repo, ['commit', '-m', 'point tracked-entry into .git/custom-attrs'])

      const ref4 = 'refs/orca/checkpoints/sta23486/dotgit-escape'
      await captureGitCheckpoint({ cwd: repo }, ref4)

      await rm(path.join(repo, 'tracked-entry'))
      await symlink('rules-empty.attrs', path.join(repo, 'tracked-entry'))
      await writeFile(path.join(repo, 'model.bin'), 'edited-dotgit-payload', 'utf8')
      await writeFile(path.join(repo, 'code.ts'), 'v5\n', 'utf8')

      expect(await restoreGitCheckpoint({ cwd: repo }, ref4)).toBe(true)
      expect(await readFile(path.join(repo, 'model.bin'), 'utf8')).toBe('edited-dotgit-payload')
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v4-must-not-mutate\n')

      // Case 5: WSL unsafe path in historical ignored target fails closed before mutation
      await writeFile(path.join(repo, '.gitignore'), 'bad:attrs\n', 'utf8')
      await rm(path.join(repo, 'tracked-entry'))
      await symlink('bad:attrs', path.join(repo, 'tracked-entry'))
      await git(repo, ['add', '.gitignore', 'tracked-entry'])
      await git(repo, ['commit', '-m', 'point tracked-entry to unsafe wsl name'])

      const ref5 = 'refs/orca/checkpoints/sta23486/wsl-unsafe-ignored'
      await captureGitCheckpoint({ cwd: repo }, ref5)

      await rm(path.join(repo, 'tracked-entry'))
      await symlink('rules-empty.attrs', path.join(repo, 'tracked-entry'))
      await writeFile(path.join(repo, 'code.ts'), 'v6-wsl-must-not-mutate\n', 'utf8')

      await expect(restoreGitCheckpoint({ cwd: repo, wslDistro: 'Ubuntu' }, ref5)).rejects.toThrow(
        /unsafe or out-of-workspace/i
      )
      expect(await readFile(path.join(repo, 'code.ts'), 'utf8')).toBe('v6-wsl-must-not-mutate\n')

      // Case 6: core.ignorecase=true resolves case-variant historical symlink target even on Linux
      const icRepo = await createTempRepo()
      await installMockLfsFilter(icRepo)
      await git(icRepo, ['config', 'core.ignorecase', 'true'])
      await writeFile(path.join(icRepo, 'rules-lfs.attrs'), '*.bin filter=lfs\n', 'utf8')
      await writeFile(path.join(icRepo, 'rules-empty.attrs'), '', 'utf8')
      await symlink('rules-lfs.attrs', path.join(icRepo, 'attrs-link'))
      await git(icRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(icRepo, 'model.bin'), 'ic-v1\n', 'utf8')
      await git(icRepo, ['add', '.'])
      await git(icRepo, ['commit', '-m', 'init ic'])
      await rm(path.join(icRepo, 'attrs-link'))
      await symlink('RULES-LFS.ATTRS', path.join(icRepo, 'attrs-link'))
      const icRef = 'refs/orca/checkpoints/sta23486/ignorecase'
      await captureGitCheckpoint({ cwd: icRepo }, icRef)

      await rm(path.join(icRepo, 'attrs-link'))
      await symlink('rules-empty.attrs', path.join(icRepo, 'attrs-link'))
      await writeFile(path.join(icRepo, 'model.bin'), 'edited-ignorecase-payload', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: icRepo }, icRef)).toBe(true)
      expect(await readFile(path.join(icRepo, 'model.bin'), 'utf8')).toBe(
        'edited-ignorecase-payload'
      )

      // Case 7: trailing slash on symlink target (rules-lfs.attrs/) does NOT read regular file as attributes
      const slashRepo = await createTempRepo()
      await installMockLfsFilter(slashRepo)
      await writeFile(path.join(slashRepo, 'rules-lfs.attrs'), '*.txt filter=lfs\n', 'utf8')
      await symlink('rules-lfs.attrs/', path.join(slashRepo, 'attrs-link'))
      await git(slashRepo, ['config', 'core.attributesFile', 'attrs-link'])
      await writeFile(path.join(slashRepo, 'note.txt'), 'v1\n', 'utf8')
      await git(slashRepo, ['add', '.'])
      await git(slashRepo, ['commit', '-m', 'init trailing slash'])
      const slashRef = 'refs/orca/checkpoints/sta23486/trailing-slash'
      await captureGitCheckpoint({ cwd: slashRepo }, slashRef)
      await writeFile(path.join(slashRepo, 'note.txt'), 'v2\n', 'utf8')
      expect(await restoreGitCheckpoint({ cwd: slashRepo }, slashRef)).toBe(true)
      expect(await readFile(path.join(slashRepo, 'note.txt'), 'utf8')).toBe('v1\n')
    }
  )
})
