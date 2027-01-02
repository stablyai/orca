import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getUpstreamStatus,
  invalidateGitUpstreamStatusReads
} from '../source-control/upstream/upstream'
import { gitFetch, gitPull } from './remote'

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
    const remoteHead = await seedSpacingOnlyTwin()
    const localHead = git(work, ['rev-parse', 'HEAD'])

    // Git prints conflicts on stdout; the message must still name the conflict.
    await expect(gitPull(work)).rejects.toThrow('CONFLICT (content): Merge conflict in file.txt')
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(remoteHead)
    const contents = await readFile(join(work, 'file.txt'), 'utf8')
    expect(contents).toContain('name = "AB"')
    expect(contents).toContain('name = "A B"')
  })

  it('honors pull.ff=only across pull.rebase modes', async () => {
    const remoteHead = await seedSpacingOnlyTwin()
    const localHead = git(work, ['rev-parse', 'HEAD'])
    git(work, ['config', 'pull.ff', 'only'])

    const setups = [
      () => {},
      () => git(work, ['config', 'pull.rebase', 'true']),
      () => {
        git(work, ['config', 'pull.rebase', 'false'])
        git(work, ['config', 'branch.topic.rebase', 'true'])
      }
    ]
    for (const setup of setups) {
      setup()
      await expect(gitPull(work)).rejects.toThrow('Not possible to fast-forward')
      expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
      expect(git(work, ['status', '--porcelain'])).toBe('')
    }

    // Behind-only pull still fast-forwards under pull.ff=only + rebase.
    git(work, ['reset', '--hard', 'HEAD~1'])
    await gitPull(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(remoteHead)
  })

  const policies = [
    { policy: 'plain', config: ['pull.rebase', 'false'] },
    { policy: 'rebase', config: ['pull.rebase', 'true'] },
    { policy: 'ff-only', config: ['pull.ff', 'only'] }
  ] as const

  it.each(policies)('$policy Pull never loses an uncommitted edit', async ({ policy, config }) => {
    await commitFile(work, 'notes.txt', 'notes\n')
    git(work, ['push', '-q'])
    const before = git(work, ['rev-parse', 'HEAD'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'remote\n', 'remote change')
    git(other, ['push', '-q', 'origin', 'topic'])
    const remoteHead = git(other, ['rev-parse', 'HEAD'])
    git(work, ['config', ...config])

    await writeFile(join(work, 'notes.txt'), 'unsaved\n')
    const unrelated = gitPull(work)
    // Git refuses to rebase over any edit; a merge or fast-forward only minds the files it changes.
    await (policy === 'rebase'
      ? expect(unrelated).rejects.toThrow('You have unstaged changes')
      : unrelated)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(policy === 'rebase' ? before : remoteHead)
    expect(await readFile(join(work, 'notes.txt'), 'utf8')).toBe('unsaved\n')

    git(work, ['checkout', '-q', 'notes.txt'])
    git(work, ['reset', '-q', '--hard', before])
    await writeFile(join(work, 'file.txt'), 'unsaved\n')
    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await readFile(join(work, 'file.txt'), 'utf8')).toBe('unsaved\n')
  })

  it('stops a rebase Pull on a conflict and keeps the local commit', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'remote\n', 'remote change')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'local\n', 'local change')
    const localHead = git(work, ['rev-parse', 'HEAD'])

    await expect(gitPull(work)).rejects.toThrow('CONFLICT (content): Merge conflict in file.txt')
    expect(git(work, ['rev-parse', 'REBASE_HEAD'])).toBe(localHead)
    git(work, ['rebase', '--abort'])
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
  })

  it.each(policies)('$policy Pull changes nothing without a connection', async ({ config }) => {
    await seedSpacingOnlyTwin()
    const localHead = git(work, ['rev-parse', 'HEAD'])
    const upstream = git(work, ['rev-parse', 'origin/topic'])
    git(work, ['config', ...config])
    git(work, ['remote', 'set-url', 'origin', join(root, 'unreachable.git')])

    await expect(gitPull(work)).rejects.toThrow('does not appear to be a git repository')
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(git(work, ['rev-parse', 'origin/topic'])).toBe(upstream)
    expect(git(work, ['status', '--porcelain'])).toBe('')
  })
})
