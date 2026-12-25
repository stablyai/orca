import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanNestedRepos } from '../../../project-groups/nested-repo-discovery'
import { inspectGitRepoForRegistrationAsync } from './repo-detection'

let root: string

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'ignore' })
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-ancestor-repo-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  git('init', '--quiet')
  mkdirSync(join(root, 'packages', 'app'), { recursive: true })
  writeFileSync(join(root, 'packages', 'app', 'index.ts'), '')
  mkdirSync(join(root, 'new-thing'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('registers a tracked subfolder as its repo root but refuses an untracked one', async () => {
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')

  expect(await inspectGitRepoForRegistrationAsync(join(root, 'packages', 'app'))).toEqual({
    isRepo: true,
    ownershipError: undefined,
    rootPath: root,
    mainRepoPath: null
  })
  expect(await inspectGitRepoForRegistrationAsync(join(root, 'new-thing'))).toEqual({
    isRepo: false,
    rootPath: join(root, 'new-thing'),
    mainRepoPath: null
  })
})

it('refuses a subfolder of an ancestor repo with no commits but keeps that repo root', async () => {
  expect(await inspectGitRepoForRegistrationAsync(join(root, 'packages', 'app'))).toEqual({
    isRepo: false,
    rootPath: join(root, 'packages', 'app'),
    mainRepoPath: null
  })
  expect(await inspectGitRepoForRegistrationAsync(root)).toMatchObject({
    isRepo: true,
    rootPath: root
  })
})

it('scans a subfolder as a repo only when registration would accept it', async () => {
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init')

  expect(await scanNestedRepos({ path: join(root, 'packages', 'app') })).toMatchObject({
    selectedPathKind: 'git_repo'
  })
  expect(await scanNestedRepos({ path: join(root, 'new-thing') })).toMatchObject({
    selectedPathKind: 'non_git_folder'
  })
})
