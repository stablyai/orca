// Perf contract (PR #56596): on a diverged branch every git status poll (3s floor while files change) re-ran the
// `git log --cherry-mark` patch-id walk, 0.2-9s of Git per poll, though only the two tips decide its answer.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
})
