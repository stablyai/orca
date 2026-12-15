import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GIT_PULL_FAST_FORWARD_ONLY_MESSAGE } from '../../../shared/git/remotes/git-remote-error'
import {
  isPullFastForwardOnly,
  preserveVerifiedDivergenceFields
} from '../../../shared/git/remotes/git-upstream-status'
import * as gitExec from '../command-runner/git-exec-file'
import {
  getUpstreamStatus,
  invalidateGitUpstreamStatusReads
} from '../source-control/upstream/upstream'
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

    await expect(gitPull(work)).rejects.toThrow()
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

  it('honors pull.ff=only across pull.rebase modes without losing local twins or breaking behind-only pulls', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localHead = git(work, ['rev-parse', 'HEAD'])

    git(work, ['config', 'pull.ff', 'only'])

    // Unset pull.rebase, pull.rebase=false, pull.rebase=true, and branch.<name>.rebase=true.
    const cases: { setup: () => void; expectRebaseGuardArgs: boolean }[] = [
      { setup: () => {}, expectRebaseGuardArgs: false },
      {
        setup: () => void git(work, ['config', 'pull.rebase', 'false']),
        expectRebaseGuardArgs: false
      },
      {
        setup: () => void git(work, ['config', 'pull.rebase', 'true']),
        expectRebaseGuardArgs: true
      },
      {
        setup: () => {
          git(work, ['config', 'pull.rebase', 'false'])
          git(work, ['config', 'branch.topic.rebase', 'true'])
        },
        expectRebaseGuardArgs: true
      }
    ]
    for (const { setup, expectRebaseGuardArgs } of cases) {
      setup()
      const original = gitExec.gitExecFileAsync
      const commands: string[][] = []
      const spy = vi.spyOn(gitExec, 'gitExecFileAsync').mockImplementation((args, options) => {
        commands.push([...args])
        return original(args, options)
      })

      await expect(gitPull(work)).rejects.toThrow(GIT_PULL_FAST_FORWARD_ONLY_MESSAGE)
      expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
      expect(() => git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toThrow()
      expect(commands.some((args) => args[0] === 'fetch')).toBe(false)
      const pullCmd = commands.find((args) => args[0] === 'pull')
      expect(pullCmd).toBeDefined()
      if (expectRebaseGuardArgs) {
        expect(pullCmd).toEqual(expect.arrayContaining(['--no-rebase', '--ff-only']))
      }
      spy.mockRestore()
    }

    // Explicit gitFastForward keeps Git's own diagnostic line instead of the pull refusal copy.
    await expect(gitFastForward(work)).rejects.toThrow(
      'fatal: Not possible to fast-forward, aborting.'
    )

    // Behind-only pull still fast-forwards cleanly under pull.ff=only + pull.rebase=true.
    git(work, ['reset', '--hard', 'HEAD~1'])
    await gitPull(work)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(git(other, ['rev-parse', 'HEAD']))
  })

  it('keeps --no-rebase on twins when pull.ff is unset with merge.ff=only + pull.rebase=true so local twin is not dropped', async () => {
    git(work, ['config', 'merge.ff', 'only'])
    git(work, ['config', 'pull.rebase', 'true'])
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localHead = git(work, ['rev-parse', 'HEAD'])

    await expect(gitPull(work)).rejects.toThrow(GIT_PULL_FAST_FORWARD_ONLY_MESSAGE)
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(localHead)
    expect(() => git(work, ['rev-parse', '--verify', 'MERGE_HEAD'])).toThrow()
  })

  it('reports pullFastForwardOnly on twin collisions (with shared config snapshot) and respects pull.ff overriding merge.ff', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    git(work, ['fetch', '-q', 'origin'])

    git(work, ['config', 'merge.ff', 'only'])
    const withMergeFf = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(withMergeFf).toMatchObject({ hasPatchIdCollision: true, pullFastForwardOnly: true })

    // Explicit pushTarget also reports pullFastForwardOnly via a single config snapshot.
    const withTarget = await getUpstreamStatus(
      work,
      { remoteName: 'origin', branchName: 'topic' },
      { divergedProbeMode: 'exact' }
    )
    expect(withTarget).toMatchObject({ hasPatchIdCollision: true, pullFastForwardOnly: true })

    // Even empty pull.ff="" or pull.ff=true overrides merge.ff=only.
    git(work, ['config', 'pull.ff', ''])
    invalidateGitUpstreamStatusReads()
    expect(
      (await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })).pullFastForwardOnly
    ).toBe(false)

    git(work, ['config', 'pull.ff', 'true'])
    invalidateGitUpstreamStatusReads()
    expect(
      (await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })).pullFastForwardOnly
    ).toBe(false)

    // preserveVerifiedDivergenceFields keeps prev.pullFastForwardOnly when omitted, and clears it on fresh false.
    const preserved = preserveVerifiedDivergenceFields(withMergeFf, {
      hasUpstream: true,
      upstreamName: withMergeFf.upstreamName,
      ahead: withMergeFf.ahead,
      behind: withMergeFf.behind,
      headOid: withMergeFf.headOid,
      upstreamOid: withMergeFf.upstreamOid
    })
    expect(preserved.pullFastForwardOnly).toBe(true)
    const cleared = preserveVerifiedDivergenceFields(withMergeFf, {
      hasUpstream: true,
      upstreamName: withMergeFf.upstreamName,
      ahead: withMergeFf.ahead,
      behind: withMergeFf.behind,
      headOid: withMergeFf.headOid,
      upstreamOid: withMergeFf.upstreamOid,
      pullFastForwardOnly: false
    })
    expect(cleared.pullFastForwardOnly).toBe(false)

    // Non-missing-key config errors (e.g. exit 128 on malformed config) return undefined rather than false.
    await expect(
      isPullFastForwardOnly(() =>
        Promise.reject(
          Object.assign(new Error('bad config'), { code: 128, stderr: 'fatal: bad config' })
        )
      )
    ).resolves.toBeUndefined()
  })
})
