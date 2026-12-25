import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { initializeCreatedGitRepo } from './repository-git-init'

let parent: string

beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), 'orca-repo-create-'))
  // Git refuses the first commit, as it does without a name and email.
  vi.stubEnv('GIT_AUTHOR_NAME', '')
  vi.stubEnv('GIT_COMMITTER_NAME', '')
})

afterEach(async () => {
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
