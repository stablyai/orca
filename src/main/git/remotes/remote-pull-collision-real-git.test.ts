import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitExec from '../command-runner/git-exec-file'
import {
  getUpstreamStatus,
  invalidateGitUpstreamStatusReads
} from '../source-control/upstream/upstream'
import { gitFastForward, gitFetch, gitPull } from './remote'

let root = ''
let work = ''
let remote = ''

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()

async function commitFile(cwd: string, name: string, content: string, msg = name): Promise<void> {
  await writeFile(join(cwd, name), content)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', msg])
}

function cloneTopic(): string {
  const other = join(root, 'other')
  git(root, ['clone', '-q', remote, 'other'])
  git(other, ['config', 'user.name', 'Other'])
  git(other, ['config', 'user.email', 'other@example.invalid'])
  git(other, ['checkout', '-q', 'topic'])
  return other
}

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-pull-collision-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  remote = join(root, 'remote.git')
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['config', 'core.autocrlf', 'false'])
  git(work, ['remote', 'add', 'origin', remote])
  await commitFile(work, 'file.txt', 'base\n', 'base')
  git(work, ['branch', '-M', 'topic'])
  git(work, ['push', '-q', '-u', 'origin', 'topic'])
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})

describe('Pull and Sync against real git', () => {
  async function seedSpacingOnlyTwin(): Promise<string> {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    return git(other, ['rev-parse', 'HEAD'])
  }

  it('reports spacing-only twins as ordinary divergence and lets Pull follow the configured rebase', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const remoteHead = await seedSpacingOnlyTwin()
    const localHead = git(work, ['rev-parse', 'HEAD'])

    await gitFetch(work)
    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/topic',
      ahead: 1,
      behind: 1,
      behindCommitsArePatchEquivalent: false,
      headOid: localHead,
      upstreamOid: remoteHead
    })

    await gitPull(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(remoteHead)
  })

  it('stops a twin Pull with both versions in a merge conflict when no pull policy is set', async () => {
    await seedSpacingOnlyTwin()

    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['diff', '--name-only', '--diff-filter=U'])).toBe('file.txt')
    const conflicted = await readFile(join(work, 'file.txt'), 'utf8')
    expect(conflicted).toContain('name = "AB"')
    expect(conflicted).toContain('name = "A B"')
  })

  it('lets git refuse a twin Pull under pull.ff=only without moving HEAD', async () => {
    git(work, ['config', 'pull.ff', 'only'])
    await seedSpacingOnlyTwin()
    const localHead = git(work, ['rev-parse', 'HEAD'])

    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(git(work, ['status', '--porcelain'])).toBe('')
  })

  it('keeps ordinary pull.rebase=true pulls unchanged when commits do not collide', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'remote.txt', 'remote\n', 'remote change')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'local.txt', 'local\n', 'local change')

    await gitPull(work)

    // Linear history: HEAD has a single parent (the remote commit), not a merge commit.
    const parents = git(work, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').slice(1)
    expect(parents).toEqual([git(other, ['rev-parse', 'HEAD'])])
    expect(await readFile(join(work, 'local.txt'), 'utf8')).toBe('local\n')
    expect(await readFile(join(work, 'remote.txt'), 'utf8')).toBe('remote\n')
  })

  it('keeps behind-only fast-forward pulls and gitFastForward unchanged', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'remote.txt', 'remote 1\n', 'remote 1')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q'])

    const original = gitExec.gitExecFileAsync
    const commands: string[][] = []
    vi.spyOn(gitExec, 'gitExecFileAsync').mockImplementation((args, options) => {
      commands.push([...args])
      return original(args, options)
    })

    await gitPull(work)
    expect(commands.some((args) => args[0] === 'fetch')).toBe(false)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))

    await commitFile(other, 'remote.txt', 'remote 2\n', 'remote 2')
    git(other, ['push', '-q', 'origin', 'topic'])
    await gitFastForward(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
  })
})
