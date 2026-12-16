import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invalidateGitUpstreamStatusReads } from '../source-control/upstream/upstream'
import { gitFastForward, gitPull } from './remote'

let root = ''
let work = ''
let other = ''

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()

async function commitFile(cwd: string, name: string, content: string): Promise<void> {
  await writeFile(join(cwd, name), content)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', name])
}

function configureClone(cwd: string): void {
  git(cwd, ['config', 'user.name', 'Orca Test'])
  git(cwd, ['config', 'user.email', 'orca@example.invalid'])
}

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-pull-autostash-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  const remote = join(root, 'remote.git')
  work = join(root, 'work')
  other = join(root, 'other')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  configureClone(work)
  git(work, ['remote', 'add', 'origin', remote])
  await commitFile(work, 'file.txt', 'base\n')
  await commitFile(work, 'other.txt', 'base\n')
  git(work, ['branch', '-M', 'topic'])
  git(work, ['push', '-q', '-u', 'origin', 'topic'])
  git(root, ['clone', '-q', '-b', 'topic', remote, 'other'])
  configureClone(other)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})

describe.each([
  ['pull.rebase with rebase.autoStash', ['pull.rebase', 'true'], ['rebase.autoStash', 'true']],
  ['a merge pull with merge.autoStash', ['pull.rebase', 'false'], ['merge.autoStash', 'true']]
])('gitPull under %s against real git', (_, reconcile, autoStash) => {
  beforeEach(() => {
    git(work, ['config', ...reconcile])
    git(work, ['config', ...autoStash])
  })

  it('reports an autostash conflict and leaves the edit in the stash', async () => {
    await commitFile(other, 'file.txt', 'upstream\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'file.txt'), 'local edit\n')

    await expect(gitPull(work)).resolves.toEqual({ autostashConflict: true })
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
    expect(git(work, ['status', '--porcelain'])).toBe('UU file.txt')
    expect(git(work, ['stash', 'list'])).toContain('stash@{0}')
    expect(git(work, ['show', 'stash@{0}:file.txt'])).toBe('local edit')
  })

  it('reports no conflict when the stashed edit reapplies cleanly', async () => {
    await commitFile(other, 'file.txt', 'upstream\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'other.txt'), 'local edit\n')

    await expect(gitPull(work)).resolves.toEqual({ autostashConflict: false })
    expect(await readFile(join(work, 'other.txt'), 'utf8')).toBe('local edit\n')
    expect(git(work, ['stash', 'list'])).toBe('')
  })

  it('ignores an upstream file whose name reads like the conflict message', async () => {
    await commitFile(other, 'could not apply autostash.txt', 'upstream\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'other.txt'), 'local edit\n')

    await expect(gitPull(work)).resolves.toEqual({ autostashConflict: false })
    expect(git(work, ['stash', 'list'])).toBe('')
  })
})

describe.each([
  ['merge.autoStash', ['pull.rebase', 'false'], ['merge.autoStash', 'true']],
  ['pull.rebase with rebase.autoStash', ['pull.rebase', 'true'], ['rebase.autoStash', 'true']]
])('gitFastForward (pull --ff-only) under %s against real git', (_, reconcile, autoStash) => {
  beforeEach(() => {
    git(work, ['config', ...reconcile])
    git(work, ['config', ...autoStash])
  })

  it('reports an autostash conflict and leaves the edit in the stash', async () => {
    await commitFile(other, 'file.txt', 'upstream\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'file.txt'), 'local edit\n')

    await expect(gitFastForward(work)).resolves.toEqual({ autostashConflict: true })
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
    expect(git(work, ['status', '--porcelain'])).toBe('UU file.txt')
    expect(git(work, ['show', 'stash@{0}:file.txt'])).toBe('local edit')
  })

  it('reports no conflict when the stashed edit reapplies cleanly', async () => {
    await commitFile(other, 'file.txt', 'upstream\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'other.txt'), 'local edit\n')

    await expect(gitFastForward(work)).resolves.toEqual({ autostashConflict: false })
    expect(await readFile(join(work, 'other.txt'), 'utf8')).toBe('local edit\n')
    expect(git(work, ['stash', 'list'])).toBe('')
  })
})
