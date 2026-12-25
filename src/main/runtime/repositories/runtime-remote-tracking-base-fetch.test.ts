import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { runWithGitFetchHeadLock } from '#shared/git/fetch/git-fetch-head-lock'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { RuntimeRemoteFetchController } from './runtime-remote-fetch-controller'
import { runRemoteTrackingBaseFetch } from './runtime-remote-tracking-base-fetch'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const base = {
  remote: 'origin',
  branch: 'main',
  ref: 'refs/remotes/origin/main',
  base: 'origin/main'
}

const topic = {
  remote: 'origin',
  branch: 'topic',
  ref: 'refs/remotes/origin/topic',
  base: 'origin/topic'
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-base-fetch-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  await gitExecFileAsync(['init', '--quiet', repoPath], { cwd: root })
  return { root, repoPath }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await gitExecFileAsync(args, { cwd })).stdout.trim()
}

async function createUpstreamRepo(root: string): Promise<string> {
  const remote = join(root, 'upstream')
  await git(root, 'init', '--quiet', remote)
  await git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(remote, 'config', 'user.name', 'Fetch Test')
  await git(remote, 'config', 'user.email', 'test@example.com')
  await git(remote, 'config', 'core.hooksPath', join(root, 'no-hooks'))
  await writeFile(join(remote, 'README.md'), 'base content\n')
  await git(remote, 'add', 'README.md')
  await git(remote, 'commit', '--quiet', '-m', 'base')
  await git(remote, 'branch', 'topic')
  await git(remote, 'commit', '--quiet', '--allow-empty', '-m', 'main only')
  return remote
}

function processIsLive(pid: number): boolean {
  try {
    return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .startsWith('Z')
  } catch {
    return false
  }
}

it.skipIf(process.platform === 'win32')(
  'ends an unresponsive SSH child before releasing a failed base refresh',
  async () => {
    const { root, repoPath } = await fixture()
    const script = join(root, 'ssh.cjs')
    const pidFile = join(root, 'ssh.pid')
    await writeFile(
      script,
      `
process.on('SIGTERM', () => {});
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setTimeout(() => process.exit(1), 8000);
`
    )
    await git(repoPath, 'remote', 'add', 'origin', 'ssh://fixture.invalid/repo')
    const unrelated = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      stdio: ['pipe', 'ignore', 'ignore']
    })
    const unrelatedExit = once(unrelated, 'close')
    await once(unrelated, 'spawn')
    let pid: number | undefined
    try {
      await expect(
        runRemoteTrackingBaseFetch(
          repoPath,
          base,
          {
            env: {
              ...process.env,
              GIT_SSH_COMMAND: `${quotePosixShell(process.execPath)} ${quotePosixShell(script)}`,
              GIT_SSH_VARIANT: 'ssh'
            }
          },
          800
        )
      ).rejects.toBeInstanceOf(GitCommandTimeoutError)
      pid = Number(await readFile(pidFile, 'utf8'))
      expect(processIsLive(pid)).toBe(false)
      expect(unrelated.exitCode).toBeNull()
      expect(unrelated.signalCode).toBeNull()
    } finally {
      if (pid && processIsLive(pid)) {
        process.kill(pid, 'SIGKILL')
      }
      unrelated.stdin.end()
      await unrelatedExit
    }
  },
  12_000
)

it('expires fetches waiting on FETCH_HEAD lock without running them after release', async () => {
  const { root, repoPath } = await fixture()
  const remote = await createUpstreamRepo(root)
  await git(repoPath, 'remote', 'add', 'origin', remote)
  const controller = new RuntimeRemoteFetchController(100)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const owner = runWithGitFetchHeadLock(repoPath, undefined, async () => {
    entered.resolve()
    await release.promise
  })
  await entered.promise
  const pendingBase = runRemoteTrackingBaseFetch(repoPath, base, {}, 100).then(
    () => 'success',
    (error) => (error instanceof GitCommandTimeoutError ? 'timeout' : 'other')
  )
  const pendingRemote = controller.getOrStartRemoteFetch(repoPath, 'origin')
  try {
    expect(await Promise.race([pendingBase, delay(2000, 'still waiting')])).toBe('timeout')
    expect(await Promise.race([pendingRemote, delay(2000, 'still waiting')])).toEqual({
      ok: false,
      errorKind: 'git_error'
    })
  } finally {
    release.resolve()
    await owner
    await pendingBase
    await pendingRemote
  }
  await expect(git(repoPath, 'rev-parse', '--verify', base.ref)).rejects.toThrow()
  await runRemoteTrackingBaseFetch(repoPath, base, {}, 5000)
  expect(await git(repoPath, 'rev-parse', base.ref)).toBe(await git(remote, 'rev-parse', 'main'))
})

it.skipIf(process.platform === 'win32')(
  'exits queued refreshes on deadline while a predecessor is still cleaning up and recovers cleanly',
  async () => {
    const { root, repoPath } = await fixture()
    const remote = await createUpstreamRepo(root)
    const topicOid = await git(remote, 'rev-parse', 'topic')
    const script = join(root, 'stall-ssh.cjs')
    const attemptsFile = join(root, 'attempts')
    await writeFile(
      script,
      `
process.on('SIGTERM', () => {});
require('node:fs').appendFileSync(${JSON.stringify(attemptsFile)}, String(process.pid) + '\\n');
setTimeout(() => process.exit(1), 8000);
`
    )
    await git(repoPath, 'remote', 'add', 'origin', 'ssh://fixture.invalid/repo')
    await git(
      repoPath,
      'config',
      'core.sshCommand',
      `${quotePosixShell(process.execPath)} ${quotePosixShell(script)}`
    )
    await git(repoPath, 'config', 'ssh.variant', 'ssh')

    const controller = new RuntimeRemoteFetchController(800)
    let firstSettled = false
    const first = controller.getOrStartRemoteTrackingBaseRefresh(repoPath, base).finally(() => {
      firstSettled = true
    })
    await expect
      .poll(async () => Boolean(await readFile(attemptsFile, 'utf8').catch(() => '')), {
        timeout: 2000
      })
      .toBe(true)

    const shared = controller.getOrStartRemoteTrackingBaseRefresh(repoPath, base)
    const queued = controller.getOrStartRemoteTrackingBaseRefresh(repoPath, topic)
    const [joined, queuedResult] = await Promise.all([shared, queued])
    const settledWhilePredecessorActive = !firstSettled

    const failed = await first
    const attempts = (await readFile(attemptsFile, 'utf8')).trim().split('\n').map(Number)
    expect(settledWhilePredecessorActive).toBe(true)
    expect(queuedResult).toEqual({ ok: false, errorKind: 'git_error' })
    expect(failed).toEqual({ ok: false, errorKind: 'git_error' })
    expect(joined).toEqual(failed)
    expect(attempts).toHaveLength(1)
    expect(processIsLive(attempts[0])).toBe(false)

    await git(repoPath, 'remote', 'set-url', 'origin', remote)
    await expect(controller.getOrStartRemoteTrackingBaseRefresh(repoPath, topic)).resolves.toEqual({
      ok: true
    })
    await expect(controller.getOrStartRemoteTrackingBaseRefresh(repoPath, topic)).resolves.toEqual({
      ok: true,
      cached: true
    })
    expect(await git(repoPath, 'rev-parse', topic.ref)).toBe(topicOid)
  },
  15_000
)
