// Perf contract (PR #56596): on a diverged branch every git status poll (3s floor while files change) re-ran the
// `git log --cherry-mark` patch-id walk, 0.2-9s of Git per poll, though only the two tips decide its answer.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { gitFetch, gitPull } from '../../remotes/remote'
import { getUpstreamStatus } from './upstream'

let root = ''
let work = ''

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
}

async function commitFile(name: string, content: string): Promise<void> {
  await writeFile(join(work, name), content)
  git(work, ['add', name])
  git(work, ['commit', '-qm', `${name}: ${content}`])
}

/** Records every Git argv the probe spawns; `failNextWalk` rejects one patch-id walk. */
function recordGit(failNextWalk = false): string[][] {
  const original = gitRunner.gitExecFileAsync
  const spawned: string[][] = []
  let failWalk = failNextWalk
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    spawned.push(args)
    if (failWalk && args.includes('--cherry-mark')) {
      failWalk = false
      return Promise.reject(new Error('walk timed out'))
    }
    return original(args, options)
  })
  return spawned
}

const walks = (spawned: string[][]): number =>
  spawned.filter((args) => args.includes('--cherry-mark')).length

/** Moves the clock past the racy-write margin the object-store scope needs after a Git write. */
function settle(): void {
  vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
}

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-diverged-probe-memo-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'test-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['remote', 'add', 'origin', join(root, 'remote.git')])
  await commitFile('base.txt', 'base')
  git(work, ['branch', '-M', 'main'])
  git(work, ['checkout', '-qb', 'feature'])
  await commitFile('feature.txt', 'feature')
  git(work, ['push', '-q', '-u', 'origin', 'feature'])
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

describe('diverged upstream probe memo', () => {
  // PR #70371: Sync should fetch and walk unchanged diverged tips only once before native Pull.
  it('uses the fetched Sync comparison once for unchanged tips', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['reset', '--hard', 'main'])
    await commitFile('local.txt', 'local')
    settle()
    const spawned = recordGit()
    await gitFetch(work, undefined, {}, true)
    const checked = await getUpstreamStatus(work)
    await gitPull(work, undefined, {}, true)
    expect(spawned.filter((args) => args[0] === 'fetch')).toHaveLength(1)
    expect(walks(spawned)).toBe(1)
    expect(git(work, ['rev-parse', 'HEAD^'])).toBe(checked.upstreamOid)
  })

  it('rechecks whitespace twins when info/attributes disappears between Sync and Pull', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['reset', '--hard', 'main'])
    await commitFile('feature.txt', 'fea ture')
    const attributes = join(work, '.git', 'info', 'attributes')
    await mkdir(join(work, '.git', 'info'), { recursive: true })
    await writeFile(attributes, 'feature.txt -diff\n')
    settle()
    const spawned = recordGit()
    await gitFetch(work, undefined, {}, true)
    const checked = await getUpstreamStatus(work)
    expect(checked.hasPatchIdCollision).toBeUndefined()
    expect(checked.behindCommitsArePatchEquivalent).toBe(false)
    await rm(attributes)
    await expect(gitPull(work, undefined, {}, true)).rejects.toThrow()
    expect(walks(spawned)).toBe(2)
    expect(git(work, ['rev-parse', 'MERGE_HEAD'])).toBe(checked.upstreamOid)
  })

  it('retries an inconclusive collision check after a fast poll instead of rebasing', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['reset', '--hard', 'main'])
    await commitFile('feature.txt', 'fea ture')
    settle()
    const spawned = recordGit(true)
    await gitFetch(work, undefined, {}, true)
    await getUpstreamStatus(work, undefined, { divergedProbeMode: 'fast' })
    await expect(gitPull(work, undefined, {}, true)).rejects.toThrow()
    expect(walks(spawned)).toBe(2)
    expect(git(work, ['rev-parse', 'MERGE_HEAD'])).toBe(git(work, ['rev-parse', 'origin/feature']))
  })

  it.each(['explicit', 'legacy', 'shadowed legacy'])(
    'refreshes a stale %s target excluded by the fetch refspec',
    async (kind) => {
      git(work, ['config', 'pull.rebase', 'true'])
      git(work, ['push', '-q', 'origin', 'main'])
      git(work, ['config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'])
      git(work, ['update-ref', 'refs/remotes/origin/feature', 'main'])
      git(work, ['reset', '--hard', 'main'])
      await commitFile('feature.txt', 'fea ture')
      git(work, ['branch', '--set-upstream-to=origin/main', 'feature'])
      if (kind === 'shadowed legacy') {
        git(work, ['tag', 'origin/feature', 'HEAD'])
      }
      const target =
        kind === 'explicit' ? { remoteName: 'origin', branchName: 'feature' } : undefined
      const spawned = recordGit()
      settle()
      await gitFetch(work, target, {}, true)
      expect(await getUpstreamStatus(work, target)).toMatchObject({
        upstreamName: 'origin/feature',
        ahead: 1,
        behind: 0
      })
      await expect(gitPull(work, target, {}, true)).rejects.toThrow()
      expect(spawned.filter((args) => args[0] === 'fetch')).toHaveLength(2)
      expect(git(work, ['rev-parse', 'MERGE_HEAD'])).toBe(
        git(work, ['rev-parse', 'refs/remotes/origin/feature'])
      )
    }
  )

  it.each(['worktree', 'global'])(
    'falls back when the %s remote changes despite matching tips',
    async (scope) => {
      git(work, ['config', 'pull.rebase', 'true'])
      git(root, ['init', '-q', '--bare', 'other.git'])
      git(work, ['remote', 'add', 'other', join(root, 'other.git')])
      git(work, ['reset', '--hard', 'main'])
      await commitFile('stale.txt', 'old tip')
      git(work, ['push', '-q', 'other', 'HEAD:refs/heads/feature'])
      git(work, ['update-ref', 'refs/remotes/origin/feature', 'HEAD'])
      git(work, ['reset', '--hard', 'main'])
      await commitFile('feature.txt', 'fea ture')
      if (scope === 'worktree') {
        git(work, ['config', 'extensions.worktreeConfig', 'true'])
      } else {
        git(work, ['config', '--unset', 'branch.feature.remote'])
      }
      git(work, ['config', `--${scope}`, 'branch.feature.remote', 'other'])
      settle()
      const spawned = recordGit()
      await gitFetch(work, undefined, {}, true)
      expect(git(work, ['rev-parse', 'FETCH_HEAD'])).toBe(
        git(work, ['rev-parse', 'origin/feature'])
      )
      if (scope === 'worktree') {
        await rm(join(work, '.git', 'config.worktree'))
      } else {
        git(work, ['config', '--global', 'branch.feature.remote', 'origin'])
      }
      await getUpstreamStatus(work)
      await expect(gitPull(work, undefined, {}, true)).rejects.toThrow()
      expect(spawned.filter((args) => args[0] === 'fetch')).toHaveLength(2)
      expect(git(work, ['rev-parse', 'MERGE_HEAD'])).toBe(
        git(work, ['rev-parse', 'origin/feature'])
      )
    }
  )

  it('never rebases after a truncated cherry walk', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['reset', '--hard', 'main'])
    await commitFile('feature.txt', 'fea ture')
    settle()
    const original = gitRunner.gitExecFileAsync
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      if (args.includes('--cherry-mark')) {
        return Promise.reject(
          Object.assign(new Error('stdout maxBuffer length exceeded'), {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          })
        )
      }
      return original(args, options)
    })
    const head = git(work, ['rev-parse', 'HEAD'])
    await gitFetch(work, undefined, {}, true)
    await getUpstreamStatus(work)
    await expect(gitPull(work, undefined, {}, true)).rejects.toThrow()
    expect(git(work, ['rev-parse', 'HEAD'])).toBe(head)
  })

  it('does not reuse a fetch from another branch after checkout', async () => {
    git(work, ['config', 'pull.rebase', 'true'])
    git(work, ['remote', 'add', 'other', join(root, 'remote.git')])
    git(work, ['update-ref', 'refs/remotes/other/feature', 'main'])
    git(work, ['branch', '--set-upstream-to=other/feature', 'main'])
    await gitFetch(work, undefined, {}, true)
    git(work, ['checkout', '-q', 'main'])
    await commitFile('feature.txt', 'fea ture')
    await getUpstreamStatus(work)
    await expect(gitPull(work, undefined, {}, true)).rejects.toThrow()
    expect(git(work, ['rev-parse', 'MERGE_HEAD'])).toBe(git(work, ['rev-parse', 'origin/feature']))
  })

  it('walks patch ids once per pair of tips and again when either tip moves', async () => {
    const pushedOid = git(work, ['rev-parse', 'HEAD'])
    // Rewording keeps the patch, so the branch is 1 ahead / 1 behind and patch-equivalent.
    git(work, ['commit', '-q', '--amend', '-m', 'reworded'])
    const amendedOid = git(work, ['rev-parse', 'HEAD'])
    settle()
    const spawned = recordGit()

    const first = await getUpstreamStatus(work)
    const second = await getUpstreamStatus(work)
    expect(first).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/feature',
      ahead: 1,
      behind: 1,
      behindCommitsArePatchEquivalent: true,
      headOid: amendedOid,
      upstreamOid: pushedOid
    })
    expect(second).toEqual(first)
    expect(walks(spawned)).toBe(1)

    await commitFile('local.txt', 'local')
    const localOid = git(work, ['rev-parse', 'HEAD'])
    settle()
    expect(await getUpstreamStatus(work)).toEqual({ ...first, ahead: 2, headOid: localOid })
    expect(walks(spawned)).toBe(2)

    git(work, ['checkout', '-q', 'main'])
    await commitFile('other.txt', 'other')
    const otherOid = git(work, ['rev-parse', 'HEAD'])
    git(work, ['checkout', '-q', 'feature'])
    git(work, ['update-ref', 'refs/remotes/origin/feature', otherOid])
    settle()
    expect(await getUpstreamStatus(work)).toEqual({
      ...first,
      ahead: 2,
      behindCommitsArePatchEquivalent: false,
      headOid: localOid,
      upstreamOid: otherOid
    })
    expect(walks(spawned)).toBe(3)
  })

  it('retries a failed walk on the next poll instead of remembering its pull-first fallback', async () => {
    git(work, ['commit', '-q', '--amend', '-m', 'reworded'])
    settle()
    const spawned = recordGit(true)

    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(true)
    expect(walks(spawned)).toBe(2)
  })

  it('adds no Git process to a branch that is only ahead', async () => {
    await commitFile('local.txt', 'local')
    settle()
    const spawned = recordGit()

    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/feature',
      ahead: 1,
      behind: 0
    })
    expect(spawned.map((args) => args[0])).toEqual(['symbolic-ref', 'rev-parse', 'rev-list'])
  })

  async function seedRebasedAttrFile(file: string): Promise<void> {
    git(work, ['checkout', '-q', 'main'])
    if (file.includes('/')) {
      await mkdir(join(work, file.slice(0, file.lastIndexOf('/'))), { recursive: true })
    }
    await commitFile(file, 'top\n1\n2\n3\n4\n5\nbottom\n')
    git(work, ['checkout', '-q', 'feature'])
    git(work, ['rebase', '-q', 'main'])
    await commitFile(file, 'top\n1\n2\n3\n4\n5\nbottom-feature\n')
    git(work, ['push', '-q', '--force-with-lease', 'origin', 'feature'])
    git(work, ['checkout', '-q', 'main'])
    await commitFile(file, 'top-main\n1\n2\n3\n4\n5\nbottom\n')
    git(work, ['checkout', '-q', 'feature'])
    git(work, ['rebase', '-q', 'main'])
  }

  it('invalidates the cached probe when .gitattributes changes diff hashing', async () => {
    await seedRebasedAttrFile('ws.txt')
    await writeFile(join(work, '.gitattributes'), 'ws.txt -diff\n')
    settle()
    const spawned = recordGit()

    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
    expect(walks(spawned)).toBe(1)

    await rm(join(work, '.gitattributes'))
    settle()
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(true)
    expect(walks(spawned)).toBe(2)
  })

  it('re-walks after gitFetch so Sync never sees a stale nested .gitattributes cache', async () => {
    await seedRebasedAttrFile('sub/ws.txt')
    settle()
    const spawned = recordGit()

    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(true)
    expect(walks(spawned)).toBe(1)

    await writeFile(join(work, 'sub/.gitattributes'), 'ws.txt -diff\n')
    await gitFetch(work)
    settle()
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
    expect(walks(spawned)).toBe(2)
  })

  it('memoizes maxBuffer overflow on the exact-diff read instead of re-overflowing every poll', async () => {
    git(work, ['commit', '-q', '--amend', '-m', 'reworded'])
    settle()
    const original = gitRunner.gitExecFileAsync
    const spawned: string[][] = []
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      spawned.push(args)
      if (args[0] === 'log' && args.includes('-p')) {
        return Promise.reject(
          Object.assign(new Error('git output exceeded maxBuffer'), {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          })
        )
      }
      return original(args, options)
    })

    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
    expect(walks(spawned)).toBe(1)
  })

  it('defers cherry-mark and git log -p walks off automatic fast divergence refresh and reuses exact cache hits', async () => {
    const pushedOid = git(work, ['rev-parse', 'HEAD'])
    git(work, ['commit', '-q', '--amend', '-m', 'reworded'])
    const amendedOid = git(work, ['rev-parse', 'HEAD'])
    settle()
    const spawned = recordGit()

    const fastCold = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'fast' })
    expect(fastCold).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/feature',
      ahead: 1,
      behind: 1,
      headOid: amendedOid,
      upstreamOid: pushedOid
    })
    expect(walks(spawned)).toBe(0)
    expect(spawned.filter((args) => args[0] === 'log' && args.includes('-p'))).toHaveLength(0)

    const exact = await getUpstreamStatus(work)
    expect(exact.behindCommitsArePatchEquivalent).toBe(true)
    expect(walks(spawned)).toBe(1)

    const beforeWarmFast = spawned.length
    const fastWarm = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'fast' })
    expect(fastWarm).toEqual(exact)
    expect(spawned.slice(beforeWarmFast).map((args) => args[0])).toEqual([
      'symbolic-ref',
      'rev-parse',
      'rev-list',
      'rev-parse'
    ])
  })

  it('runs only one tip rev-parse and zero walks on uncacheable repos during fast automatic refresh', async () => {
    const pushedOid = git(work, ['rev-parse', 'HEAD'])
    await mkdir(join(work, '.git', 'reftable'), { recursive: true })
    git(work, ['commit', '-q', '--amend', '-m', 'reworded'])
    const amendedOid = git(work, ['rev-parse', 'HEAD'])
    settle()
    const spawned = recordGit()

    const fastUncacheable = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'fast' })
    expect(fastUncacheable).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/feature',
      ahead: 1,
      behind: 1,
      headOid: amendedOid,
      upstreamOid: pushedOid
    })
    expect(walks(spawned)).toBe(0)
    expect(spawned.filter((args) => args[0] === 'log' && args.includes('-p'))).toHaveLength(0)
    // Probe portion after symbolic-ref, rev-parse HEAD@{u}, rev-list --count is only the single tip rev-parse.
    expect(spawned.map((args) => args[0])).toEqual([
      'symbolic-ref',
      'rev-parse',
      'rev-list',
      'rev-parse'
    ])
  })
})
