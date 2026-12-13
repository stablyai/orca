// Perf contract (#66422): a branch whose tracked origin/<branch> was deleted costs one status read per poll, plus one
// `git config --list -z` after start, after each Fetch/Pull, and after the 5-minute negative cache expires.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import * as gitStream from '../../command-runner/git-stream-stdout'
import { gitFetch } from '../../remotes/remote'
import { getStatus } from '../status/status-read'
import { clearEffectiveUpstreamStatusCaches } from './effective-upstream-status-cache'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

let root = ''
let work = ''

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
}

/** Records every Git argv a status read spawns, except the config read whose file stamps cache it outside tests. */
function recordStatusReadGit(): string[][] {
  const spawned: string[][] = []
  const execFile = gitRunner.gitExecFileAsync
  const streamStdout = gitStream.gitStreamStdout
  const record = (args: string[]): void => {
    if (!(args[0] === 'config' && args.includes('--show-origin'))) {
      spawned.push(args)
    }
  }
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    record(args)
    return execFile(args, options)
  })
  vi.spyOn(gitStream, 'gitStreamStdout').mockImplementation((args, options) => {
    record(args)
    return streamStdout(args, options)
  })
  return spawned
}

const poll = async () => (await getStatus(work, { includeLineStats: false })).upstreamStatus

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-gone-upstream-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', '-b', 'main', 'origin.git'])
  git(root, ['init', '-q', '-b', 'main', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['remote', 'add', 'origin', join(root, 'origin.git')])
  await writeFile(join(work, 'base.txt'), 'base\n')
  git(work, ['add', 'base.txt'])
  git(work, ['commit', '-qm', 'base'])
  git(work, ['checkout', '-qb', 'feat'])
  git(work, ['push', '-q', '-u', 'origin', 'feat'])
  git(work, ['push', '-q', 'origin', '--delete', 'feat'])
})

afterEach(async () => {
  clearEffectiveUpstreamStatusCaches()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('gone upstream status polling', () => {
  it('reads only status, plus push config once per Fetch, while origin/<branch> stays deleted', async () => {
    const spawned = recordStatusReadGit()
    const gone = { hasUpstream: false, upstreamName: 'origin/feat', hasConfiguredPushTarget: true }

    expect(await poll()).toEqual({ ...gone, ahead: 0, behind: 0 })
    expect(spawned.map((args) => args.find((arg) => arg === 'status' || arg === '--list'))).toEqual(
      ['status', '--list']
    )

    spawned.length = 0
    expect(await poll()).toMatchObject(gone)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]).toContain('status')

    await gitFetch(work)
    spawned.length = 0
    expect(await poll()).toMatchObject(gone)
    expect(spawned.filter((args) => !args.includes('status'))).toEqual([['config', '--list', '-z']])
  })
})
