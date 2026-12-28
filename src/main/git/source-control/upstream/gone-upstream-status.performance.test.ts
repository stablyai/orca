// Perf contract (#66422): a branch whose tracked ref was deleted costs one status read per poll, plus one push-config
// read after start and after each config edit; every poll used to walk its other refs (7 Git processes).
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import * as gitStream from '../../command-runner/git-stream-stdout'
import { gitFetch } from '../../remotes/remote'
import { getStatus } from '../status/status-read'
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

function recordStatusReadGit(): string[] {
  const spawned: string[] = []
  const execFile = gitRunner.gitExecFileAsync
  const streamStdout = gitStream.gitStreamStdout
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
    spawned.push(args.join(' '))
    return execFile(args, options)
  })
  vi.spyOn(gitStream, 'gitStreamStdout').mockImplementation((args, options) => {
    spawned.push(args.includes('status') ? 'status' : args.join(' '))
    return streamStdout(args, options)
  })
  return spawned
}

/** Config stamps are only reused once the file's timestamps have settled. */
function settleStampClock(): void {
  vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
}

const poll = async () => (await getStatus(work, { includeLineStats: false })).upstreamStatus

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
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
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('gone upstream status polling', () => {
  it('reads only status until the config changes, while the tracked ref stays deleted', async () => {
    const configReads = ['config --list --show-origin -z', 'status', 'config --list -z']
    const gone = { hasUpstream: false, upstreamName: 'origin/feat', hasConfiguredPushTarget: true }
    settleStampClock()
    const spawned = recordStatusReadGit()

    expect(await poll()).toMatchObject(gone)
    expect(spawned.splice(0)).toEqual(configReads)

    await gitFetch(work)
    spawned.length = 0
    expect(await poll()).toMatchObject(gone)
    expect(spawned.splice(0)).toEqual(['status'])

    git(work, ['config', 'branch.feat.description', 'edited'])
    settleStampClock()
    expect(await poll()).toMatchObject(gone)
    expect(spawned.splice(0)).toEqual(configReads)
  })
})
