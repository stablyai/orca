import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { configureSshSigning } from '../../ssh-signing-real-git.test-fixture'

import {
  abortMerge,
  abortRebase,
  readOperationInProgress
} from '../../source-control/mutations/git-conflict-operation'
import { applyCommit, recoverSequencer } from './commit-actions'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function commitFile(name: string, content: string, message: string): Promise<string> {
  await writeFile(join(repoPath, name), content)
  await git(['add', name])
  await git(['commit', '-q', '-m', message])
  return git(['rev-parse', 'HEAD'])
}

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-commit-actions-'))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'])
  await git(['config', 'user.email', 'commit-actions@example.invalid'])
  await git(['config', 'user.name', 'Commit Actions'])
  // The reported trigger: log.showSignature makes `git show` also print the signature.
  await git(['config', 'log.showSignature', 'true'])
  configureSshSigning(repoPath)
  await git(['config', 'commit.gpgsign', 'true'])
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('applyCommit empty revert against the real Git binary', () => {
  it('refuses a revert retried while a multi-commit revert is paused at that commit', async () => {
    await commitFile('one.txt', 'one\n', 'one')
    const target = await commitFile('two.txt', 'two\n', 'two')
    const second = await commitFile('three.txt', 'three\n', 'three')
    const third = await commitFile('four.txt', 'four\n', 'four')
    await git(['revert', '--no-edit', target])
    await expect(git(['revert', '--no-edit', second, target, third])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    const result = await applyCommit(repoPath, 'revert', target)

    expect(result).toEqual({
      outcome: 'refused',
      message: 'Finish or abort the revert in progress before trying again.'
    })
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toContain('two')
  })
})

describe('paused cherry-pick sequence against the real Git binary', () => {
  it('refuses a Continue that would drop the step Git refused over local changes', async () => {
    await commitFile('a.txt', 'base\n', 'base a')
    await commitFile('b.txt', 'base\n', 'base b')
    await git(['checkout', '-q', '-b', 'side'])
    await commitFile('a.txt', 'side\n', 'side a')
    await commitFile('b.txt', 'side\n', 'side b')
    await git(['checkout', '-q', '-'])
    await writeFile(join(repoPath, 'b.txt'), 'local\n')
    await expect(git(['cherry-pick', 'HEAD..side'])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    expect(await readOperationInProgress(repoPath)).toBe('cherry-pick')
    await expect(recoverSequencer(repoPath, 'cherry-pick', 'continue')).rejects.toThrow(
      /would skip it/
    )
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toMatch(
      /^pick \S+ side b\n/
    )
  })
})

describe('abort over an ignored local file against the real Git binary', () => {
  it.each([
    ['merge', 'side', abortMerge],
    ['rebase', 'side', abortRebase],
    ['cherry-pick', 'HEAD..side', (path: string) => recoverSequencer(path, 'cherry-pick', 'abort')]
  ] as const)('keeps it when a %s is aborted', async (operation, target, abort) => {
    await commitFile('local.env', 'template\n', 'track env')
    await commitFile('a.txt', 'base\n', 'base')
    await git(['checkout', '-q', '-b', 'side'])
    await git(['rm', '-q', 'local.env'])
    await commitFile('.gitignore', 'local.env\n', 'untrack env')
    await commitFile('a.txt', 'side\n', 'side')
    await git(['checkout', '-q', '-'])
    const head = await commitFile('a.txt', 'main\n', 'main')
    await expect(git([operation, target])).rejects.toThrow()
    await writeFile(join(repoPath, 'local.env'), 'SECRET=1\n')

    await expect(abort(repoPath)).rejects.toThrow(
      'Abort would overwrite an ignored file (local.env).'
    )
    expect(await readFile(join(repoPath, 'local.env'), 'utf8')).toBe('SECRET=1\n')
    expect(await readOperationInProgress(repoPath)).toBe(operation)

    await unlink(join(repoPath, 'local.env'))
    await abort(repoPath)
    expect(await readFile(join(repoPath, 'local.env'), 'utf8')).toBe('template\n')
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
  })
})

describe('abort with an autostash that holds an ignored file, against the real Git binary', () => {
  const secret = () => readFile(join(repoPath, 'local.env'), 'utf8')

  async function divergeAndStageIgnoredFile(): Promise<void> {
    await commitFile('.gitignore', 'local.env\n', 'ignore env')
    await commitFile('a.txt', 'base\n', 'base')
    await git(['checkout', '-q', '-b', 'side'])
    await commitFile('a.txt', 'side\n', 'side')
    await git(['checkout', '-q', '-'])
    await commitFile('a.txt', 'main\n', 'main')
    await git(['branch', 'other'])
    await writeFile(join(repoPath, 'local.env'), 'stashed\n')
    await git(['add', '-f', 'local.env'])
  }

  it.each([
    ['rebase', abortRebase],
    ['cherry-pick', (path: string) => recoverSequencer(path, 'cherry-pick', 'abort')],
    ['revert', (path: string) => recoverSequencer(path, 'revert', 'abort')]
  ] as const)('aborts a %s despite an older merge autostash', async (operation, abort) => {
    await divergeAndStageIgnoredFile()
    await expect(git(['merge', '--squash', '--autostash', 'side'])).rejects.toThrow()
    await git(['checkout', '-q', 'HEAD', '--', '.'])
    await expect(git([operation, 'side'])).rejects.toThrow()
    await git(['rev-parse', '--verify', 'MERGE_AUTOSTASH'])
    await writeFile(join(repoPath, 'local.env'), 'SECRET=1\n')

    await abort(repoPath)
    expect(await secret()).toBe('SECRET=1\n')
    expect(await readOperationInProgress(repoPath)).toBeNull()
  })

  it.each(['--merge', '--apply'])(
    'aborts a merge inside a rebase %s, but not the rebase that restores the file',
    async (backend) => {
      await divergeAndStageIgnoredFile()
      await expect(git(['rebase', backend, '--autostash', 'side'])).rejects.toThrow()
      await git(['checkout', '-q', 'HEAD', '--', '.'])
      await expect(git(['merge', 'other'])).rejects.toThrow()
      await writeFile(join(repoPath, 'local.env'), 'SECRET=1\n')

      await abortMerge(repoPath)
      expect(await secret()).toBe('SECRET=1\n')
      expect(await readOperationInProgress(repoPath)).toBe('rebase')

      await expect(abortRebase(repoPath)).rejects.toThrow(
        'Abort would overwrite an ignored file (local.env).'
      )
      expect(await secret()).toBe('SECRET=1\n')
    }
  )

  it.for(['files', 'reftable'])(
    'refuses a merge abort that restores the file from a %s repository',
    async (format, context) => {
      if (format === 'reftable') {
        repoPath = join(scratchDir, format)
        try {
          await git(['init', '-q', '--ref-format=reftable', repoPath], scratchDir)
        } catch (error) {
          // Git before 2.45 lacks the option or the format.
          if (/unknown (?:option|ref storage format)/.test(String(error))) {
            return context.skip()
          }
          throw error
        }
        await git(['config', 'user.email', 'commit-actions@example.invalid'])
        await git(['config', 'user.name', 'Commit Actions'])
      }
      await divergeAndStageIgnoredFile()
      await expect(git(['merge', '--autostash', 'side'])).rejects.toThrow()
      await writeFile(join(repoPath, 'local.env'), 'SECRET=1\n')

      await expect(abortMerge(repoPath)).rejects.toThrow(
        'Abort would overwrite an ignored file (local.env).'
      )
      expect(await secret()).toBe('SECRET=1\n')
    }
  )
})

describe('shallow-clone boundary revert guard against the real Git binary', () => {
  it('refuses reverting a shallow-clone boundary commit whose real parent is missing', async () => {
    await commitFile('keep.txt', 'v1\n', 'initial')
    await commitFile('edit.txt', 'v2\n', 'second')

    const shallowPath = join(repoPath, '..', 'shallow-clone')
    await execFileAsync('git', ['clone', '--depth=1', pathToFileURL(repoPath).href, shallowPath])
    const shallowHead = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath })
    ).stdout.trim()

    const result = await applyCommit(shallowPath, 'revert', shallowHead)

    expect(result).toEqual({
      outcome: 'refused',
      message:
        "Can't revert a shallow-clone boundary commit because its parent isn't in local history. Fetch more history first."
    })
    const headAfter = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath })
    ).stdout.trim()
    expect(headAfter).toBe(shallowHead)
  })

  it('refuses cherry-picking a shallow-clone boundary commit while still allowing a true root commit', async () => {
    await commitFile('keep.txt', 'v1\n', 'initial')
    await commitFile('edit.txt', 'v2\n', 'second')

    const shallowPath = join(repoPath, '..', 'shallow-cherry-pick')
    await git(['clone', '--depth=1', pathToFileURL(repoPath).href, shallowPath], scratchDir)
    await git(['config', 'user.email', 'commit-actions@example.invalid'], shallowPath)
    await git(['config', 'user.name', 'Commit Actions'], shallowPath)
    const shallowHead = await git(['rev-parse', 'HEAD'], shallowPath)
    await git(['rm', '-q', 'keep.txt'], shallowPath)
    await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'delete keep'], shallowPath)
    const afterDelete = await git(['rev-parse', 'HEAD'], shallowPath)

    const refused = await applyCommit(shallowPath, 'cherry-pick', shallowHead)

    expect(refused.outcome).toBe('refused')
    expect(await git(['rev-parse', 'HEAD'], shallowPath)).toBe(afterDelete)
    await expect(readFile(join(shallowPath, 'keep.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })

    const defaultBranch = await git(['branch', '--show-current'])
    await git(['checkout', '-q', '--orphan', 'independent'])
    await git(['rm', '-rf', '-q', '.'])
    const trueRoot = await commitFile('root-only.txt', 'root\n', 'true root')
    await git(['checkout', '-q', defaultBranch])

    const landed = await applyCommit(repoPath, 'cherry-pick', trueRoot)

    expect(landed.outcome).toBe('landed')
    expect(await git(['show', 'HEAD:root-only.txt'])).toBe('root')
  })
})

describe('applyCommit protects ignored local files', () => {
  it.each(['cherry-pick', 'revert'] as const)(
    'refuses %s before overwriting ignored local content and lands over an identical file',
    async (operation) => {
      await commitFile('README.md', 'project\n', 'initial')
      let target: string
      if (operation === 'cherry-pick') {
        const branch = await git(['branch', '--show-current'])
        await git(['checkout', '-qb', 'side'])
        target = await commitFile('config.env', 'incoming\n', 'add shared config')
        await git(['checkout', '-q', branch])
      } else {
        await commitFile('config.env', 'incoming\n', 'add shared config')
        await git(['rm', 'config.env'])
        await git(['commit', '-qm', 'remove shared config'])
        target = await git(['rev-parse', 'HEAD'])
      }
      await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
      await writeFile(join(repoPath, 'config.env'), 'local only\n')
      const before = await git(['rev-parse', 'HEAD'])
      expect(await git(['status', '--porcelain'])).toBe('')

      const result = await applyCommit(repoPath, operation, target)

      expect(result).toEqual({
        outcome: 'refused',
        message: 'Git did not create a commit. Check the checkout and try again.'
      })
      expect(await git(['rev-parse', 'HEAD'])).toBe(before)
      expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('local only\n')
      expect(await readOperationInProgress(repoPath)).toBeNull()

      await rename(join(repoPath, 'config.env'), join(repoPath, 'backup.env'))
      await writeFile(join(repoPath, 'config.env'), 'incoming\n')
      expect((await applyCommit(repoPath, operation, target)).outcome).toBe('landed')
      expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('incoming\n')
      expect(await readFile(join(repoPath, 'backup.env'), 'utf8')).toBe('local only\n')
    }
  )

  it('protects a file inside an ignored directory when the commit adds a child of that file', async () => {
    await commitFile('README.md', 'project\n', 'initial')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    await mkdir(join(repoPath, 'config', 'settings'), { recursive: true })
    const target = await commitFile('config/settings/app.json', '{}\n', 'add config directory')
    await git(['checkout', '-q', branch])
    await mkdir(join(repoPath, 'config'), { recursive: true })
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), 'config/\n')
    await writeFile(join(repoPath, 'config', 'settings'), 'local only\n')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('refused')
    expect(await readFile(join(repoPath, 'config', 'settings'), 'utf8')).toBe('local only\n')
  })

  it('preserves an ignored local file in a modify/delete conflict', async () => {
    await commitFile('config.env', 'original\n', 'add config')
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    const target = await commitFile('config.env', 'incoming\n', 'change config')
    await git(['checkout', '-q', branch])
    await git(['rm', 'config.env'])
    await git(['commit', '-qm', 'remove config'])
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), '*.env\n')
    await writeFile(join(repoPath, 'config.env'), 'local only\n')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('refused')
    expect(await readFile(join(repoPath, 'config.env'), 'utf8')).toBe('local only\n')
    expect(await readOperationInProgress(repoPath)).toBeNull()
  })

  it('refuses when HEAD deleted one of two identical files and renamed the other', async () => {
    const env = 'one\ntwo\nthree\nfour\nfive\nsix\n'
    const files = ['packages/a/.env', 'packages/b/.env']
    for (const file of files) {
      await mkdir(join(repoPath, file, '..'), { recursive: true })
      await commitFile(file, env, `add ${file}`)
    }
    const branch = await git(['branch', '--show-current'])
    await git(['checkout', '-qb', 'side'])
    for (const file of files) {
      await writeFile(join(repoPath, file), `${env}seven\n`)
    }
    await git(['commit', '-qam', 'edit both'])
    const target = await git(['rev-parse', 'HEAD'])
    await git(['checkout', '-q', branch])
    await git(['rm', '-q', files[0]])
    await mkdir(join(repoPath, 'pkgs', 'b'), { recursive: true })
    await git(['mv', files[1], 'pkgs/b/.env'])
    await writeFile(join(repoPath, 'pkgs', 'b', '.env'), env.replace('one', 'changed'))
    await git(['add', 'pkgs'])
    await commitFile('.gitignore', '/packages/*/.env\n', 'move packages')
    await mkdir(join(repoPath, 'packages', 'a'), { recursive: true })
    await writeFile(join(repoPath, files[0]), 'SECRET=mine\n')
    expect(await git(['status', '--porcelain'])).toBe('')

    expect((await applyCommit(repoPath, 'cherry-pick', target)).outcome).toBe('refused')
    expect(await readFile(join(repoPath, files[0]), 'utf8')).toBe('SECRET=mine\n')
  })

  it('compares an ignored symlink by its link text', async (context) => {
    await commitFile('AGENTS.md', 'guide\n', 'add guide')
    const link = join(repoPath, 'CLAUDE.md')
    try {
      await symlink('AGENTS.md', link)
    } catch {
      return context.skip()
    }
    await git(['add', 'CLAUDE.md'])
    await git(['commit', '-qm', 'link guide'])
    await git(['rm', '-q', '--cached', 'CLAUDE.md'])
    const target = await commitFile('.gitignore', 'CLAUDE.md\n', 'stop tracking link')

    await unlink(link)
    await symlink('LOCAL.md', link)
    expect((await applyCommit(repoPath, 'revert', target)).outcome).toBe('refused')
    expect(await readlink(link)).toBe('LOCAL.md')

    await unlink(link)
    await symlink('AGENTS.md', link)
    expect((await applyCommit(repoPath, 'revert', target)).outcome).toBe('landed')
    expect(await readlink(link)).toBe('AGENTS.md')
  })
})
