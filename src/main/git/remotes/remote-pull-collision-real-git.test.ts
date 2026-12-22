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
import { hasUpstreamPatchIdCollision } from '../../../shared/git/remotes/git-upstream-status'
import { gitFastForward, gitPull } from './remote'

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

describe('gitPull patch-id collision safety against real git', () => {
  it('merges unfetched whitespace twins under pull.rebase=true so the local commit is kept in a conflict', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])

    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localHead = git(work, ['rev-parse', 'HEAD'])

    // Git prints conflicts on stdout; the message must still name the conflict.
    await expect(gitPull(work)).rejects.toThrow('CONFLICT (content): Merge conflict in file.txt')
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(
      git(other, ['rev-parse', 'HEAD'])
    )
    const contents = await readFile(join(work, 'file.txt'), 'utf8')
    expect(contents).toContain('name = "AB"')
    expect(contents).toContain('name = "A B"')
  })

  it('merges already-fetched whitespace twins without an extra fetch', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')

    const original = gitExec.gitExecFileAsync
    const commands: string[][] = []
    vi.spyOn(gitExec, 'gitExecFileAsync').mockImplementation((args, options) => {
      commands.push([...args])
      return original(args, options)
    })

    await expect(gitPull(work)).rejects.toThrow()
    expect(commands.some((args) => args[0] === 'fetch')).toBe(false)
    expect(commands.some((args) => args[0] === 'pull' && args.includes('--no-rebase'))).toBe(true)
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(
      git(other, ['rev-parse', 'HEAD'])
    )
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

  it('falls back to merge when the exact-diff probe overflows maxBuffer after a patch-id match', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')

    const original = gitExec.gitExecFileAsync
    vi.spyOn(gitExec, 'gitExecFileAsync').mockImplementation((args, options) => {
      if (args[0] === 'log') {
        const overflow = Object.assign(new Error('stdout maxBuffer length exceeded'), {
          code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        })
        return Promise.reject(overflow)
      }
      return original(args, options)
    })

    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(
      git(other, ['rev-parse', 'HEAD'])
    )
  })

  it('fetches and merges when a configured upstream has no local tracking ref yet', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    // Remove the local tracking ref while keeping branch.topic.remote/merge configured.
    git(work, ['update-ref', '-d', 'refs/remotes/origin/topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localHead = git(work, ['rev-parse', 'HEAD'])

    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(
      git(other, ['rev-parse', 'HEAD'])
    )
  })

  it('skips collision pre-fetch when pull.rebase is disabled, while honoring branch.<name>.rebase=true', async () => {
    git(work, ['config', 'pull.rebase', 'false'])
    const other = cloneTopic()
    await commitFile(other, 'remote.txt', 'remote\n', 'remote change')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'local.txt', 'local\n', 'local change')

    const original = gitExec.gitExecFileAsync
    const commands: string[][] = []
    vi.spyOn(gitExec, 'gitExecFileAsync').mockImplementation((args, options) => {
      commands.push([...args])
      return original(args, options)
    })

    await gitPull(work)
    expect(commands.some((args) => args[0] === 'fetch')).toBe(false)

    // branch.topic.rebase=true overrides pull.rebase=false and still protects whitespace twins.
    git(work, ['config', 'branch.topic.rebase', 'true'])
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')

    await expect(gitPull(work)).rejects.toThrow()
    expect(git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toBe(
      git(other, ['rev-parse', 'HEAD'])
    )
  })

  it('reports twins as pushing to the upstream only when git push would land there', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    git(work, ['fetch', '-q', 'origin'])

    const same = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(same).toMatchObject({ hasPatchIdCollision: true, pushesToUpstream: true })

    git(work, ['remote', 'add', 'fork', remote])
    git(work, ['config', 'branch.topic.pushRemote', 'fork'])
    invalidateGitUpstreamStatusReads()
    const fork = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(fork.hasPatchIdCollision).toBe(true)
    expect(fork.pushesToUpstream).toBeUndefined()

    // A recorded base on the upstream makes plain Push refuse, so Force Push alone is not offered either.
    git(work, ['config', '--unset', 'branch.topic.pushRemote'])
    git(work, ['config', 'branch.topic.base', 'origin/topic'])
    invalidateGitUpstreamStatusReads()
    const refused = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(refused.hasPatchIdCollision).toBe(true)
    expect(refused.pushesToUpstream).toBeUndefined()
  })

  it('honors pull.ff=only across pull.rebase modes instead of merging twins', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localHead = git(work, ['rev-parse', 'HEAD'])
    git(work, ['fetch', '-q'])
    const exact = { divergedProbeMode: 'exact' as const }
    expect(hasUpstreamPatchIdCollision(await getUpstreamStatus(work, undefined, exact))).toBe(true)
    git(work, ['config', 'pull.ff', 'only'])
    expect((await getUpstreamStatus(work, undefined, exact)).pullFastForwardOnly).toBe(true)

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
      expect(() => git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toThrow()
    }

    // Behind-only pull still fast-forwards under pull.ff=only + rebase.
    git(work, ['reset', '--hard', 'HEAD~1'])
    await gitPull(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
  })

  it('keeps rebase.autoStash for a behind-only pull under pull.ff=only', async () => {
    git(work, ['config', 'pull.ff', 'only'])
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['config', 'rebase.autoStash', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'base\nremote\n', 'remote edit')
    git(other, ['push', '-q', 'origin', 'topic'])
    await writeFile(join(work, 'file.txt'), 'local\nbase\n')

    await gitPull(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
    expect(await readFile(join(work, 'file.txt'), 'utf8')).toBe('local\nbase\nremote\n')
  })
})
