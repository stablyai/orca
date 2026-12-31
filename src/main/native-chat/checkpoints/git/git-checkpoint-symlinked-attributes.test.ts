import { execFile } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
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
})
