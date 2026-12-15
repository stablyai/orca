// Perf contract (PR #56596): on a diverged branch every git status poll (3s floor while files change) re-ran the
// `git log --cherry-mark` patch-id walk, 0.2-9s of Git per poll, though only the two tips decide its answer.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { gitFetch } from '../../remotes/remote'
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
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.useFakeTimers({ shouldAdvanceTime: true })
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-diverged-probe-memo-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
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
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

describe('diverged upstream probe memo', () => {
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

  // Perf contract (PR #69535): twin-collision reads must share the single git config snapshot rather than adding a second spawn.
  it('shares the single git config snapshot on twin reads without adding an extra config spawn', async () => {
    const other = join(root, 'other')
    git(root, ['clone', '-q', join(root, 'remote.git'), 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'feature'])
    await writeFile(join(other, 'twin.txt'), 'name = "A B"\n')
    git(other, ['add', 'twin.txt'])
    git(other, ['commit', '-qm', 'remote twin'])
    git(other, ['push', '-q', 'origin', 'feature'])
    git(work, ['fetch', '-q', 'origin'])
    await commitFile('twin.txt', 'name = "AB"\n')
    git(work, ['config', 'merge.ff', 'only'])
    settle()
    const spawned = recordGit()

    const status = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(status).toMatchObject({ hasPatchIdCollision: true, pullFastForwardOnly: true })
    expect(spawned.filter((args) => args[0] === 'config')).toEqual([['config', '--list', '-z']])
  })

  // Perf contract (PR #69535): a failed config snapshot load must not trigger a second git config --list spawn from nested runners.
  it('does not double-spawn git config --list -z when nested snapshot loading fails', async () => {
    const other = join(root, 'other')
    git(root, ['clone', '-q', join(root, 'remote.git'), 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'feature'])
    await writeFile(join(other, 'twin.txt'), 'name = "A B"\n')
    git(other, ['add', 'twin.txt'])
    git(other, ['commit', '-qm', 'remote twin'])
    git(other, ['push', '-q', 'origin', 'feature'])
    git(work, ['fetch', '-q', 'origin'])
    await commitFile('twin.txt', 'name = "AB"\n')
    git(work, ['config', 'merge.ff', 'only'])
    settle()

    const original = gitRunner.gitExecFileAsync
    const spawned: string[][] = []
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      spawned.push([...args])
      if (args[0] === 'config' && args[1] === '--list') {
        return Promise.reject(new Error('bad config'))
      }
      return original(args, options)
    })

    const status = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(status).toMatchObject({ hasPatchIdCollision: true, pullFastForwardOnly: true })
    expect(spawned.filter((args) => args[0] === 'config' && args[1] === '--list')).toHaveLength(1)
  })
})
