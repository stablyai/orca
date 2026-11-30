import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import { WorkerChildEnvCache } from './worker-thread-child-env-cache'
import {
  ChildProcessHostRouter,
  usesReadOnlyGitHost,
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcessHost
} from './worker-thread-child-process'
import type {
  WorkerThreadChildEvent,
  WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'

class FakeWorkerTransport extends EventEmitter implements WorkerRequestTransport {
  readonly sent: unknown[] = []
  terminated = false

  postMessage(message: unknown): void {
    this.sent.push(message)
  }

  emitEvent(event: WorkerThreadChildEvent): void {
    this.emit('message', event)
  }

  crash(code = 1): void {
    this.emit('exit', code)
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }

  unref(): void {}
}

function isRequestType(
  message: unknown,
  type: WorkerThreadChildRequest['type']
): message is WorkerThreadChildRequest {
  if (typeof message !== 'object' || message === null || !('type' in message)) {
    return false
  }
  return message.type === type
}

function isSyncEnvMessage(
  message: unknown
): message is Extract<WorkerThreadChildRequest, { type: 'sync-env' }> {
  return isRequestType(message, 'sync-env')
}

describe('child process host routing', () => {
  const originalPath = process.env.PATH

  afterEach(() => {
    if (originalPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPath
    }
  })

  it('never routes mutations, hook-bearing commands, or non-read-only commands to the utility host', () => {
    expect(usesReadOnlyGitHost({ program: 'git', args: ['status'] })).toBe(true)
    expect(
      usesReadOnlyGitHost({
        program: '/usr/bin/git',
        args: ['-C', '/repo', '--no-optional-locks', 'status', '--porcelain=v2']
      })
    ).toBe(true)
    expect(
      usesReadOnlyGitHost({
        program: 'C:\\Program Files\\Git\\cmd\\git.exe',
        args: ['rev-parse', 'HEAD']
      })
    ).toBe(true)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['config', '--get', 'user.name'] })).toBe(
      true
    )
    expect(usesReadOnlyGitHost({ program: 'git', args: ['branch', '--list'] })).toBe(true)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['worktree', 'list'] })).toBe(true)

    expect(usesReadOnlyGitHost({ program: 'git', args: ['commit', '-m', 'msg'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['-C', '/repo', 'commit'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['checkout', 'main'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['rebase', 'origin/main'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['branch', '-D', 'old'] })).toBe(false)
    expect(
      usesReadOnlyGitHost({ program: 'git', args: ['branch', '--list', '--no-list', 'new-branch'] })
    ).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['config', 'user.name', 'x'] })).toBe(false)
    expect(
      usesReadOnlyGitHost({ program: 'git', args: ['config', '--list', '--unset', 'user.name'] })
    ).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['push', 'origin', 'main'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'git', args: ['ls-remote', 'origin'] })).toBe(false)
    expect(usesReadOnlyGitHost({ program: 'gh', args: ['pr', 'view'] })).toBe(false)
    expect(
      usesReadOnlyGitHost({ program: 'git', args: ['status'], inProcessOnly: true })
    ).toBe(false)

    const inProcessWorkers: FakeWorkerTransport[] = []
    const hostedWorkers: FakeWorkerTransport[] = []
    const router = new ChildProcessHostRouter(
      new WorkerThreadChildProcessHost(() => {
        const w = new FakeWorkerTransport()
        inProcessWorkers.push(w)
        return w
      }),
      new WorkerThreadChildProcessHost(
        () => {
          const w = new FakeWorkerTransport()
          hostedWorkers.push(w)
          return w
        },
        { breaker: { initialCooldownMs: 5_000, maxCooldownMs: 60_000 } }
      )
    )

    router.spawn({ program: 'git', args: ['commit', '-m', 'x'] })
    router.spawn({ program: 'git', args: ['status'], inProcessOnly: true })
    expect(hostedWorkers).toHaveLength(0)
    expect(inProcessWorkers).toHaveLength(1)
    expect(inProcessWorkers[0].sent.filter((m) => isRequestType(m, 'spawn'))).toHaveLength(2)

    // POSIX read-only Git uses ownedPosixGroup (terminationBarrier: true) without a mutation fence and routes to the host.
    router.spawn({
      program: 'git',
      args: ['-C', '/repo', '--no-optional-locks', 'status'],
      terminationBarrier: true
    })
    expect(hostedWorkers).toHaveLength(1)
    expect(hostedWorkers[0].sent.filter((m) => isRequestType(m, 'spawn'))).toHaveLength(1)
  })

  it('falls back in-process after one hosted failure and keeps readiness aligned with the active pool', async () => {
    let clock = 10_000
    const inProcessWorkers: FakeWorkerTransport[] = []
    const hostedWorkers: FakeWorkerTransport[] = []

    const router = new ChildProcessHostRouter(
      new WorkerThreadChildProcessHost(() => {
        const w = new FakeWorkerTransport()
        inProcessWorkers.push(w)
        return w
      }),
      new WorkerThreadChildProcessHost(
        () => {
          const w = new FakeWorkerTransport()
          hostedWorkers.push(w)
          return w
        },
        { breaker: { initialCooldownMs: 5_000, maxCooldownMs: 60_000, now: () => clock } }
      )
    )

    const readSpec = { program: 'git', args: ['status'] }

    // Warm in-process pool first (simulates earlier non-read command).
    const inProcessReady = router.whenReady({ program: 'git', args: ['commit'] })
    inProcessWorkers[0].emitEvent({ type: 'ready' })
    expect(await inProcessReady).toBe(true)

    // Hosted starts and crashes before answering 'ready': readiness falls back to in-process.
    const readReady = router.whenReady(readSpec)
    expect(hostedWorkers).toHaveLength(1)
    hostedWorkers[0].crash(1)
    expect(await readReady).toBe(true)
    expect(router.isReady(readSpec)).toBe(true)
    expect(router.available(readSpec)).toBe(true)

    // Subsequent read falls back in-process without starting another hosted worker.
    router.spawn(readSpec)
    expect(hostedWorkers).toHaveLength(1)
    expect(inProcessWorkers[0].sent.filter((m) => isRequestType(m, 'spawn'))).toHaveLength(1)

    // After cooldown, hosted recovers and handles reads again.
    clock += 5_000
    expect(router.isReady(readSpec)).toBe(false)
    expect(hostedWorkers).toHaveLength(2)
    hostedWorkers[1].emitEvent({ type: 'ready' })
    expect(router.isReady(readSpec)).toBe(true)

    // Mid-run hosted crash fails only the in-flight read, trips the breaker, and falls back after one failure.
    const inflight = router.spawn(readSpec)
    const errors: (Error & { code?: string })[] = []
    inflight.on('error', (err) => errors.push(err))
    hostedWorkers[1].crash(1)
    expect(errors).toHaveLength(1)
    expect(errors[0].code).toBe(WORKER_CHILD_ABANDONED_CODE)

    // Next read immediately routes in-process; no third hosted worker is spawned while breaker is open.
    router.spawn(readSpec)
    expect(hostedWorkers).toHaveLength(2)
    expect(inProcessWorkers[0].sent.filter((m) => isRequestType(m, 'spawn'))).toHaveLength(2)
  })

  it('syncs the updated PATH to a respawned worker before its first spawn', () => {
    let clock = 1_000
    const hostedWorkers: FakeWorkerTransport[] = []
    const host = new WorkerThreadChildProcessHost(
      () => {
        const w = new FakeWorkerTransport()
        hostedWorkers.push(w)
        return w
      },
      { breaker: { initialCooldownMs: 5_000, maxCooldownMs: 60_000, now: () => clock } }
    )

    process.env.PATH = '/old/bin'
    host.spawn({ program: 'git', args: ['status'], envPreset: 'non-interactive-git' })
    expect(hostedWorkers).toHaveLength(1)
    const firstSync = hostedWorkers[0].sent[0]
    expect(isSyncEnvMessage(firstSync)).toBe(true)
    if (isSyncEnvMessage(firstSync)) {
      expect(firstSync.env.PATH).toBe('/old/bin')
    }

    // Update PATH, crash the worker, advance past cooldown, and respawn.
    process.env.PATH = '/new/bin'
    hostedWorkers[0].crash(1)
    clock += 5_000

    host.spawn({ program: 'git', args: ['status'], envPreset: 'non-interactive-git' })
    expect(hostedWorkers).toHaveLength(2)
    const respawnSync = hostedWorkers[1].sent[0]
    expect(isSyncEnvMessage(respawnSync)).toBe(true)
    expect(isRequestType(hostedWorkers[1].sent[1], 'spawn')).toBe(true)

    // Even if the surviving utility process had the old PATH, WorkerChildEnvCache picks up the synced PATH.
    const cache = new WorkerChildEnvCache()
    cache.sync({ PATH: '/stale/utility/bin' })
    if (isSyncEnvMessage(respawnSync)) {
      cache.sync(respawnSync.env)
    }
    const resolved = cache.resolve({ envPreset: 'non-interactive-git' })
    expect(resolved.PATH).toBe('/new/bin')
  })
})
