import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { initializeCreatedGitRepo } from './repository-git-init'

const missed = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    lstat: (path: string) =>
      path === missed.path
        ? Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
        : actual.lstat(path)
  }
})

let parent: string

beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), 'orca-repo-create-'))
  // Git refuses the first commit, as it does without a name and email.
  vi.stubEnv('GIT_AUTHOR_NAME', '')
  vi.stubEnv('GIT_COMMITTER_NAME', '')
})

afterEach(async () => {
  missed.path = ''
  vi.unstubAllEnvs()
  await rm(parent, { recursive: true, force: true })
})

it('keeps a repository that was already there when the first commit fails', async () => {
  const target = join(parent, 'existing')
  await mkdir(target)
  await gitExecFileAsync(['init'], { cwd: target, hostGit: true })
  await writeFile(join(target, 'work.txt'), 'unsaved work')

  // `true`: Windows reported the WSL folder missing, so the caller believes it made it.
  expect(await initializeCreatedGitRepo(target, true)).not.toBeNull()

  expect(await readFile(join(target, 'work.txt'), 'utf8')).toBe('unsaved work')
  expect(await readdir(join(target, '.git'))).toContain('HEAD')
})

it('removes the folder it made when the first commit fails, so Create can be retried', async () => {
  const target = join(parent, 'new')
  await mkdir(target)

  expect(await initializeCreatedGitRepo(target, true)).not.toBeNull()

  expect(await readdir(parent)).toEqual([])
})

it('keeps a damaged .git without HEAD when the first commit fails', async () => {
  const target = join(parent, 'damaged')
  await mkdir(join(target, '.git'), { recursive: true })
  await writeFile(join(target, '.git', 'description'), 'mine')

  expect(await initializeCreatedGitRepo(target, false)).not.toBeNull()

  expect(await readFile(join(target, '.git', 'description'), 'utf8')).toBe('mine')
})

it('keeps the objects of a damaged .git that Windows reported missing', async () => {
  const target = join(parent, 'missed')
  await mkdir(target)
  const git = (...args: string[]) => gitExecFileAsync(args, { cwd: target, hostGit: true })
  await git('init')
  await writeFile(join(target, 'work.txt'), 'staged work')
  await git('add', 'work.txt')
  await rm(join(target, '.git', 'HEAD'))
  missed.path = join(target, '.git')

  expect(await initializeCreatedGitRepo(target, true)).not.toBeNull()

  expect((await git('show', ':work.txt')).stdout.trim()).toBe('staged work')
})
