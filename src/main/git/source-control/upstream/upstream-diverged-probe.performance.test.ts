// Perf contract (PR #56596): on a diverged branch every git status poll (3s floor while files change) re-ran the
// `git log --cherry-mark` patch-id walk, 0.2-9s of Git per poll, though only the two tips decide its answer.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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

/** Records every Git argv the probe spawns. */
function recordGit(): string[][] {
  const original = gitRunner.gitExecFileAsync
  const spawned: string[][] = []
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    spawned.push(args)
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
  // N is the number of diverged commits on each side; the counts must not grow with it.
  it.each([
    ['Pull', false, 1],
    ['Pull', false, 10],
    ['Pull', true, 1],
    ['Pull', true, 10],
    ['Sync', false, 1],
    ['Sync', false, 10],
    ['Sync', true, 1],
    ['Sync', true, 10]
  ] as const)('bounds %s with pull.rebase=%s at %i diverged commits', async (action, rebase, n) => {
    git(work, ['config', 'pull.rebase', String(rebase)])
    for (let i = 1; i < n; i += 1) {
      await commitFile(`feature-${i}.txt`, 'feature')
    }
    git(work, ['push', '-q', 'origin', 'feature'])
    git(work, ['reset', '--hard', 'main'])
    for (let i = 0; i < n; i += 1) {
      await commitFile(`local-${i}.txt`, 'local')
    }
    settle()
    const trace = join(root, 'trace.json')
    vi.stubEnv('GIT_TRACE2_EVENT', trace)
    const spawned = recordGit()
    const sync = action === 'Sync'
    if (sync) {
      await gitFetch(work)
      await getUpstreamStatus(work)
    }
    await gitPull(work, undefined, {}, sync)
    if (sync) {
      const status = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'fast' })
      expect(status).toMatchObject({ ahead: rebase ? n : n + 1, behind: 0 })
    }
    // Trace2 includes the fetch Git runs internally during pull.
    const events = (await readFile(trace, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const fetches = events.filter((event) => event.event === 'cmd_name' && event.name === 'fetch')
    expect(fetches).toHaveLength(sync ? 2 : 1)
    if (sync) {
      expect(spawned).toHaveLength(14)
    } else {
      expect(spawned.map((args) => args[0])).toEqual([
        'rev-parse',
        'symbolic-ref',
        'rev-parse',
        'pull'
      ])
    }
    expect(walks(spawned)).toBe(sync ? 1 : 0)
    expect(git(work, ['rev-parse', rebase ? `HEAD~${n}` : 'HEAD^2'])).toBe(
      git(work, ['rev-parse', 'origin/feature'])
    )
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
