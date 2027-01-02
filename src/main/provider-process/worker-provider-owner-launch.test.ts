import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import type * as NetModule from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeOutputPlanDigest,
  currentExecutionIdentity,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionPlan
} from '../storage-admission'
import { DeferredProviderOwner } from './deferred-provider-owner'
import type { ProviderSpawnSpec } from './provider-process-supervisor'
import { launchProviderOwnerOnWorker } from './worker-provider-owner-launch'
import type * as WorkerChildModule from '../worker-thread-child-process/worker-thread-child-process'
import { WorkerThreadChildProcessHost } from '../worker-thread-child-process/worker-thread-child-process'
import { serveWorkerThreadChildProcesses } from '../worker-thread-child-process/worker-thread-child-process-server'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import type { WorkerThreadChildRequest } from '../worker-thread-child-process/worker-thread-child-process-protocol'

const workerMock: {
  readyNow: boolean
  host: WorkerThreadChildProcessHost | null
} = vi.hoisted(() => ({
  readyNow: false,
  host: null
}))

const pipeGate = vi.hoisted(() => ({
  active: false,
  seventhReached: null as (() => void) | null,
  releaseSeventh: null as (() => void) | null,
  releasePromise: null as Promise<void> | null,
  arm(): { reached: Promise<void>; release: () => void } {
    this.active = true
    let reachedResolve!: () => void
    let releaseResolve!: () => void
    const reached = new Promise<void>((resolve) => {
      reachedResolve = resolve
    })
    const releasePromise = new Promise<void>((resolve) => {
      releaseResolve = resolve
    })
    this.seventhReached = reachedResolve
    this.releaseSeventh = releaseResolve
    this.releasePromise = releasePromise
    return {
      reached,
      release: () => {
        this.active = false
        releaseResolve()
      }
    }
  },
  reset(): void {
    this.active = false
    this.seventhReached = null
    this.releaseSeventh?.()
    this.releaseSeventh = null
    this.seventhReached = null
    this.releasePromise = null
  }
}))

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof NetModule>()
  const connect: typeof actual.connect = ((...args: Parameters<typeof actual.connect>) => {
    const socket = actual.connect(...args)
    if (!pipeGate.active) {
      return socket
    }
    const realWrite = socket.write.bind(socket)
    // Intercept only the 7th provider pipe header write so connectPipe stays in flight over MessageChannel.
    socket.write = ((chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
      const text =
        typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : ''
      const callback =
        typeof encodingOrCb === 'function'
          ? (encodingOrCb as (err?: Error | null) => void)
          : typeof cb === 'function'
            ? (cb as (err?: Error | null) => void)
            : undefined
      if (pipeGate.active && text.endsWith(' 7\n') && pipeGate.releasePromise) {
        const pendingRelease = pipeGate.releasePromise
        const notifyReached = pipeGate.seventhReached
        pipeGate.seventhReached = null
        notifyReached?.()
        void pendingRelease.then(() => {
          if (socket.destroyed) {
            callback?.(new Error('Socket destroyed'))
            return
          }
          if (callback) {
            realWrite(chunk as string, callback)
          } else {
            realWrite(chunk as string)
          }
        })
        return true
      }
      if (typeof encodingOrCb === 'function') {
        return realWrite(chunk as string, encodingOrCb as (err?: Error | null) => void)
      }
      if (typeof cb === 'function') {
        return realWrite(
          chunk as string,
          encodingOrCb as BufferEncoding,
          cb as (err?: Error | null) => void
        )
      }
      return realWrite(chunk as string)
    }) as Socket['write']
    return socket
  }) as typeof actual.connect
  return {
    ...actual,
    connect
  }
})

vi.mock('../worker-thread-child-process/worker-thread-child-process', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkerChildModule>()
  return {
    ...actual,
    spawnWorkerReadyNow: () => workerMock.readyNow,
    whenSpawnWorkerReady: async () => workerMock.readyNow,
    spawnProviderOwnerOnWorkerThread: (
      spec: Parameters<typeof actual.spawnProviderOwnerOnWorkerThread>[0],
      signal?: AbortSignal
    ) => {
      if (!workerMock.host) {
        return Promise.reject(new Error('Test worker host not initialized'))
      }
      return workerMock.host.spawnProviderOwner(spec, signal)
    }
  }
})

function createInProcessWorkerHost(): {
  host: WorkerThreadChildProcessHost
  sentRequests: WorkerThreadChildRequest[]
  cancelDelivered: Promise<void>
  workerErrorCount: () => number
  close: () => void
} {
  const { port1, port2 } = new MessageChannel()
  const sentRequests: WorkerThreadChildRequest[] = []
  let errorCount = 0
  let resolveCancel!: () => void
  const cancelDelivered = new Promise<void>((resolve) => {
    resolveCancel = resolve
  })
  serveWorkerThreadChildProcesses(port2)
  port2.on('message', (message: WorkerThreadChildRequest) => {
    if (message.type === 'cancel-provider-owner') {
      resolveCancel()
    }
  })
  const emitter = new EventEmitter()
  const transport: WorkerRequestTransport = {
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    removeAllListeners: () => emitter.removeAllListeners(),
    postMessage: (message) => {
      sentRequests.push(message as WorkerThreadChildRequest)
      port1.postMessage(message)
    },
    terminate: async () => {
      port1.close()
      port2.close()
      return 0
    },
    unref: () => {
      port1.unref()
      port2.unref()
    }
  }
  port1.on('message', (event: { type?: string }) => {
    if (event.type === 'provider-owner-error') {
      errorCount += 1
    }
    emitter.emit('message', event)
  })
  const host = new WorkerThreadChildProcessHost(() => transport)
  return {
    host,
    sentRequests,
    cancelDelivered,
    workerErrorCount: () => errorCount,
    close: () => {
      port1.close()
      port2.close()
    }
  }
}

function makePlanAndDecision(
  dir: string,
  attemptId: string,
  expiresInMs: number,
  canonicalCwd: string = dir
): { plan: StorageAdmissionPlan; decision: StorageAdmissionAdmittedDecision } {
  const plan: StorageAdmissionPlan = {
    attemptId,
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass: 'managed-workspace',
    route: 'provider-worker',
    agent: 'claude',
    cwd: dir,
    outputDestinations: { workspace: dir }
  }
  const decision: StorageAdmissionAdmittedDecision = {
    status: 'admitted',
    attemptId: plan.attemptId,
    executionIdentity: plan.executionIdentity,
    launchClass: plan.launchClass,
    route: plan.route,
    agent: plan.agent,
    outputPlanDigest: computeOutputPlanDigest(plan),
    canonicalCwd,
    canonicalRoots: {
      workspace: dir,
      build: dir,
      cache: dir,
      scratch: dir,
      render: dir,
      vm: dir
    },
    envPatch: {},
    decidedAtMs: 0,
    monotonicExpiresAtMs: performance.now() + expiresInMs
  }
  return { plan, decision }
}

function makeMarkerSpec(dir: string, markerFile: string): ProviderSpawnSpec {
  return {
    program: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
    command: process.execPath,
    env: {},
    cwd: dir,
    detached: true,
    supervised: true,
    scriptOwner: false,
    lifetime: 'one-shot',
    closeRequest: 'stdin-end-and-sigterm',
    stdinEndGraceMs: 1_000,
    sigtermGraceMs: 3_000
  }
}

function makeOwner(): DeferredProviderOwner {
  const owner = new DeferredProviderOwner()
  for (const stream of owner.stdio) {
    stream?.on('error', () => {})
  }
  return owner
}

describe.skipIf(process.platform === 'win32')('launchProviderOwnerOnWorker', () => {
  let closeHost: (() => void) | null = null
  const tempDirs: string[] = []

  afterEach(() => {
    pipeGate.reset()
    workerMock.readyNow = false
    workerMock.host = null
    closeHost?.()
    closeHost = null
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('spawns the provider owner through the worker and attaches its 7 sockets without calling spawnHere', async () => {
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    const spec: ProviderSpawnSpec = {
      program: process.execPath,
      args: ['-e', 'process.stdout.write("hello-from-worker"); process.stderr.write("err-msg")'],
      command: process.execPath,
      env: process.env,
      cwd: process.cwd(),
      detached: true,
      supervised: true,
      scriptOwner: false,
      lifetime: 'one-shot',
      closeRequest: 'stdin-end-and-sigterm',
      stdinEndGraceMs: 1_000,
      sigtermGraceMs: 3_000
    }
    const owner = makeOwner()
    const spawnHere = vi.fn(() => {
      throw new Error('spawnHere should not run when worker succeeds')
    })

    await launchProviderOwnerOnWorker(owner, spec, spawnHere, 5_000)

    expect(spawnHere).not.toHaveBeenCalled()
    expect(owner.pid).toBeGreaterThan(1)
    const stdout = await new Promise<string>((resolve) => {
      let data = ''
      owner.stdio[1]?.on('data', (chunk: Buffer) => {
        data += chunk.toString('utf8')
      })
      owner.stdio[1]?.on('end', () => resolve(data))
      owner.stdio[1]?.on('close', () => resolve(data))
    })
    expect(stdout).toBe('hello-from-worker')
  })

  it('falls back to spawnHere when the worker is not ready', async () => {
    workerMock.readyNow = false
    const spec: ProviderSpawnSpec = {
      program: process.execPath,
      args: ['-e', 'process.exit(0)'],
      command: process.execPath,
      env: process.env,
      cwd: process.cwd(),
      detached: true,
      supervised: true,
      scriptOwner: false,
      lifetime: 'one-shot',
      closeRequest: 'stdin-end-and-sigterm',
      stdinEndGraceMs: 1_000,
      sigtermGraceMs: 3_000
    }
    const owner = makeOwner()
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-ran')
    })
    const errors: Error[] = []
    owner.on('error', (err: Error) => errors.push(err))

    await launchProviderOwnerOnWorker(owner, spec, spawnHere, 5_000)

    expect(spawnHere).toHaveBeenCalledTimes(1)
    expect(errors[0]?.message).toBe('fallback-ran')
  })

  it('falls back to spawnHere once when the worker cannot start the owner', async () => {
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    const spec: ProviderSpawnSpec = {
      program: '/nonexistent/orca-provider-exec',
      args: [],
      command: process.execPath,
      env: process.env,
      cwd: process.cwd(),
      detached: true,
      supervised: true,
      scriptOwner: false,
      lifetime: 'one-shot',
      closeRequest: 'stdin-end-and-sigterm',
      stdinEndGraceMs: 1_000,
      sigtermGraceMs: 3_000
    }
    const owner = makeOwner()
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-ran')
    })
    const errors: Error[] = []
    owner.on('error', (err: Error) => errors.push(err))

    await launchProviderOwnerOnWorker(owner, spec, spawnHere, 5_000)

    expect(spawnHere).toHaveBeenCalledTimes(1)
    expect(errors.map((error) => error.message)).toEqual(['fallback-ran'])
    expect(owner.pid).toBeUndefined()
  })

  it('delivers cancel-provider-owner over real MessageChannel while 7th pipe is held and never spawns', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-cancel-')))
    tempDirs.push(dir)
    const markerFile = join(dir, 'spawned.txt')
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    const gate = pipeGate.arm()
    const abortController = new AbortController()
    const { plan, decision } = makePlanAndDecision(dir, 'worker-abort-1', 5_000)
    const owner = makeOwner()
    const errPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-must-not-run')
    })

    const launchPromise = launchProviderOwnerOnWorker(
      owner,
      makeMarkerSpec(dir, markerFile),
      spawnHere,
      5_000,
      {
        decision,
        plan,
        signal: abortController.signal
      }
    )

    await gate.reached
    abortController.abort()
    await setup.cancelDelivered
    expect(setup.sentRequests.some((req) => req.type === 'cancel-provider-owner')).toBe(true)
    gate.release()
    await launchPromise

    expect((await errPromise).message).toContain('storage_admission_denied:canceled')
    expect(spawnHere).not.toHaveBeenCalled()
    expect(existsSync(markerFile)).toBe(false)
  })

  it('denies worker spawn over real MessageChannel when deadlineAtEpochMs expires while 7th pipe is held (and parent timeout cancels)', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-expiry-')))
    tempDirs.push(dir)
    const markerFile = join(dir, 'spawned.txt')
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    // 1. Worker-side epoch expiry over real MessageChannel without cancel-provider-owner.
    const { ProviderOwnerListener } = await import('./provider-owner-channels')
    const listener = new ProviderOwnerListener()
    const sockPath = await listener.listen()
    const workerGate = pipeGate.arm()
    const directExpiryPromise = setup.host.spawnProviderOwner({
      nonce: listener.nonce,
      path: sockPath,
      program: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
      cwd: dir,
      env: {},
      storageAdmission: {
        attemptId: 'worker-direct-expiry-1',
        // ast-grep-ignore: test-no-wall-clock -- exercises real cross-thread epoch deadline expiry.
        deadlineAtEpochMs: Date.now() + 80,
        canonicalCwd: dir
      }
    })
    await workerGate.reached
    // ast-grep-ignore: test-no-wall-clock -- wait past real cross-thread epoch deadline before releasing 7th pipe.
    const workerReleaseAt = Date.now() + 120
    await vi.waitFor(
      () => {
        // ast-grep-ignore: test-no-wall-clock -- exercises real cross-thread epoch deadline expiry.
        expect(Date.now()).toBeGreaterThanOrEqual(workerReleaseAt)
      },
      { timeout: 1_000, interval: 10 }
    )
    workerGate.release()
    await expect(directExpiryPromise).rejects.toThrow(/storage_admission_denied:deadline_exceeded/)
    expect(existsSync(markerFile)).toBe(false)
    await listener.close()

    // 2. Parent timeout in launchProviderOwnerOnWorker sends cancel-provider-owner over real MessageChannel.
    const gate = pipeGate.arm()
    const { plan, decision } = makePlanAndDecision(dir, 'worker-expiry-1', 80)
    const owner = makeOwner()
    const errPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-must-not-run')
    })

    const launchPromise = launchProviderOwnerOnWorker(
      owner,
      makeMarkerSpec(dir, markerFile),
      spawnHere,
      5_000,
      {
        decision,
        plan,
        signal: new AbortController().signal
      }
    )

    await gate.reached
    await launchPromise
    await setup.cancelDelivered
    expect(setup.sentRequests.some((req) => req.type === 'cancel-provider-owner')).toBe(true)
    gate.release()
    await vi.waitFor(() => {
      expect(setup.workerErrorCount()).toBe(2)
    })

    expect((await errPromise).message).toContain('storage_admission_denied:deadline_exceeded')
    expect(spawnHere).not.toHaveBeenCalled()
    expect(existsSync(markerFile)).toBe(false)
  })

  it('rejects delayed IPC delivery on receipt via deadlineHrtimeNs without transit renewal', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-ipc-delay-')))
    tempDirs.push(dir)
    const markerFile = join(dir, 'spawned.txt')
    const { ProviderOwnerListener } = await import('./provider-owner-channels')
    const listener = new ProviderOwnerListener()
    const sockPath = await listener.listen()
    const { port1, port2 } = new MessageChannel()
    serveWorkerThreadChildProcesses(port2)
    let pipeAttempted = false
    const gate = pipeGate.arm()
    void gate.reached.then(() => {
      pipeAttempted = true
    })
    try {
      await new Promise<void>((resolve) => {
        port1.once('message', (msg: { type?: string }) => {
          if (msg.type === 'ready') {
            resolve()
          }
        })
      })
      const deadlineNs = process.hrtime.bigint() + 50_000_000n
      const dispatchAtNs = deadlineNs + 30_000_000n
      // ast-grep-ignore: test-no-wall-clock -- far-future epoch ensures only hrtime deadline rejects.
      const farFutureEpochMs = Date.now() + 60_000
      // Simulate IPC queue/transit delay past original expiry before dispatching to worker port.
      await vi.waitFor(
        () => {
          expect(process.hrtime.bigint()).toBeGreaterThanOrEqual(dispatchAtNs)
        },
        { timeout: 1_000, interval: 10 }
      )
      const errorPromise = new Promise<{ type: string; error?: { message?: string } }>(
        (resolve) => {
          port1.on('message', (msg: { type: string; error?: { message?: string } }) => {
            if (msg.type === 'provider-owner-error' || msg.type === 'provider-owner-spawned') {
              resolve(msg)
            }
          })
        }
      )
      port1.postMessage({
        type: 'spawn-provider-owner',
        id: 1,
        spec: {
          nonce: listener.nonce,
          path: sockPath,
          program: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
          cwd: dir,
          env: {},
          storageAdmission: {
            attemptId: 'worker-delayed-ipc-1',
            deadlineAtEpochMs: farFutureEpochMs,
            deadlineHrtimeNs: deadlineNs.toString(),
            canonicalCwd: dir
          }
        }
      })
      const response = await errorPromise
      expect(response.type).toBe('provider-owner-error')
      expect(response.error?.message).toContain('storage_admission_denied:deadline_exceeded')
      expect(pipeAttempted).toBe(false)
      expect(existsSync(markerFile)).toBe(false)
    } finally {
      gate.release()
      port1.close()
      port2.close()
      await listener.close()
    }
  })

  it('denies worker spawn monotonically when Date.now jumps backward after receipt and fails closed on invalid deadlineHrtimeNs', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-clock-jump-')))
    tempDirs.push(dir)
    const markerFile = join(dir, 'spawned.txt')
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    const { ProviderOwnerListener } = await import('./provider-owner-channels')
    const listener = new ProviderOwnerListener()
    const sockPath = await listener.listen()
    // ast-grep-ignore: test-no-wall-clock -- simulates a backward wall-clock jump after receipt.
    const originalNow = Date.now()
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => originalNow)
    try {
      const workerGate = pipeGate.arm()
      const deadlineNs = process.hrtime.bigint() + 80_000_000n
      const expiryPromise = setup.host.spawnProviderOwner({
        nonce: listener.nonce,
        path: sockPath,
        program: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
        cwd: dir,
        env: {},
        storageAdmission: {
          attemptId: 'worker-monotonic-clock-1',
          deadlineAtEpochMs: originalNow + 80,
          deadlineHrtimeNs: deadlineNs.toString(),
          canonicalCwd: dir
        }
      })
      await workerGate.reached
      // Jump wall clock backward by 60 seconds after the worker received deadlineHrtimeNs.
      dateNowSpy.mockImplementation(() => originalNow - 60_000)
      const releaseAtNs = deadlineNs + 40_000_000n
      await vi.waitFor(
        () => {
          expect(process.hrtime.bigint()).toBeGreaterThanOrEqual(releaseAtNs)
        },
        { timeout: 1_000, interval: 10 }
      )
      workerGate.release()
      await expect(expiryPromise).rejects.toThrow(/storage_admission_denied:deadline_exceeded/)
      expect(existsSync(markerFile)).toBe(false)

      const invalidValues: unknown[] = ['', '0', '-5', '12.3', 'NaN', '007', 123]
      for (const [index, badValue] of invalidValues.entries()) {
        await expect(
          setup.host.spawnProviderOwner({
            nonce: listener.nonce,
            path: sockPath,
            program: process.execPath,
            args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
            cwd: dir,
            env: {},
            storageAdmission: {
              attemptId: `worker-monotonic-invalid-${index}`,
              deadlineAtEpochMs: originalNow + 60_000,
              deadlineHrtimeNs: badValue as string,
              canonicalCwd: dir
            }
          })
        ).rejects.toThrow(/storage_admission_denied:deadline_exceeded/)
      }
      expect(existsSync(markerFile)).toBe(false)
    } finally {
      dateNowSpy.mockRestore()
      await listener.close()
    }
  })

  it('denies worker spawn over real MessageChannel on canonicalCwd mismatch', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-cwd-')))
    const otherDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-other-')))
    tempDirs.push(dir, otherDir)
    const markerFile = join(dir, 'spawned.txt')
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    // 1. Direct worker-side check over real MessageChannel with real 7-pipe socket.
    const { ProviderOwnerListener } = await import('./provider-owner-channels')
    const listener = new ProviderOwnerListener()
    const sockPath = await listener.listen()
    await expect(
      setup.host.spawnProviderOwner({
        nonce: listener.nonce,
        path: sockPath,
        program: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, 'yes')`],
        cwd: dir,
        env: {},
        storageAdmission: {
          attemptId: 'worker-cwd-direct-1',
          // ast-grep-ignore: test-no-wall-clock -- exercises real cross-thread epoch deadline expiry.
          deadlineAtEpochMs: Date.now() + 5_000,
          canonicalCwd: otherDir
        }
      })
    ).rejects.toThrow(/storage_admission_denied:invalid_root_path/)
    await listener.close()
    expect(existsSync(markerFile)).toBe(false)

    // 2. Parent launchProviderOwnerOnWorker also refuses before spawning or falling back.
    const { plan, decision } = makePlanAndDecision(dir, 'worker-cwd-1', 5_000, otherDir)
    const owner = makeOwner()
    const errPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-must-not-run')
    })

    await launchProviderOwnerOnWorker(owner, makeMarkerSpec(dir, markerFile), spawnHere, 5_000, {
      decision,
      plan,
      signal: new AbortController().signal
    })

    expect((await errPromise).message).toContain('storage_admission_denied:invalid_root_path')
    expect(spawnHere).not.toHaveBeenCalled()
    expect(existsSync(markerFile)).toBe(false)
  })

  it('spawns cleanly over real MessageChannel when admission is valid and delayed 7th pipe releases in time', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-ok-')))
    tempDirs.push(dir)
    const markerFile = join(dir, 'spawned.txt')
    const setup = createInProcessWorkerHost()
    closeHost = setup.close
    workerMock.host = setup.host
    workerMock.readyNow = true
    expect(await setup.host.whenReady()).toBe(true)

    const gate = pipeGate.arm()
    const { plan, decision } = makePlanAndDecision(dir, 'worker-ok-1', 5_000, dir)
    const owner = makeOwner()
    const spawnHere = vi.fn(() => {
      throw new Error('fallback-must-not-run')
    })

    const launchPromise = launchProviderOwnerOnWorker(
      owner,
      makeMarkerSpec(dir, markerFile),
      spawnHere,
      5_000,
      {
        decision,
        plan,
        signal: new AbortController().signal
      }
    )

    await gate.reached
    gate.release()
    await launchPromise

    expect(spawnHere).not.toHaveBeenCalled()
    expect(owner.pid).toBeGreaterThan(1)
    await vi.waitFor(() => {
      expect(existsSync(markerFile)).toBe(true)
    })
  })

  function createCaptureWorkerHost(replyWithCancel: boolean): {
    host: WorkerThreadChildProcessHost
    sentRequests: WorkerThreadChildRequest[]
  } {
    const sentRequests: WorkerThreadChildRequest[] = []
    const emitter = new EventEmitter()
    const transport: WorkerRequestTransport = {
      on: (event, listener) => emitter.on(event, listener),
      off: (event, listener) => emitter.off(event, listener),
      removeAllListeners: () => emitter.removeAllListeners(),
      postMessage: (message) => {
        const req = message as WorkerThreadChildRequest
        sentRequests.push(req)
        if (replyWithCancel && req.type === 'spawn-provider-owner') {
          queueMicrotask(() =>
            emitter.emit('message', {
              type: 'provider-owner-error',
              id: req.id,
              error: {
                message: 'storage_admission_denied:canceled:test-capture',
                code: 'STORAGE_ADMISSION_DENIED',
                terminal: true
              }
            })
          )
        }
      },
      terminate: async () => 0,
      unref: () => {}
    }
    return { host: new WorkerThreadChildProcessHost(() => transport), sentRequests }
  }

  it.each([
    { label: '0 ms pause (valid control)', pauseMs: 0, expectedDeadline: '1080000000' },
    { label: '30 ms pause shortens budget', pauseMs: 30, expectedDeadline: '1050000000' },
    { label: '100 ms pause fails closed in parent', pauseMs: 100, expectedDeadline: null }
  ])(
    'samples hrtime.bigint before performance.now in parent: $label',
    async ({ pauseMs, expectedDeadline }) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worker-parent-pause-')))
      tempDirs.push(dir)
      const markerFile = join(dir, 'spawned.txt')
      const { host, sentRequests } = createCaptureWorkerHost(expectedDeadline !== null)
      workerMock.host = host
      workerMock.readyNow = true

      const gate = expectedDeadline === null ? pipeGate.arm() : null
      let pipeAttempted = false
      void gate?.reached.then(() => {
        pipeAttempted = true
      })

      const { plan, decision } = makePlanAndDecision(dir, `parent-pause-${pauseMs}`, 80, dir)
      decision.monotonicExpiresAtMs = 1080
      let hrtimeRead = false
      const hrtimeSpy = vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => {
        hrtimeRead = true
        return 1_000_000_000n
      })
      const perfSpy = vi
        .spyOn(performance, 'now')
        .mockImplementation(() => (hrtimeRead ? 1000 + pauseMs : 1000))
      try {
        const owner = makeOwner()
        const errPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
        const spawnHere = vi.fn(() => {
          throw new Error('fallback-must-not-run')
        })
        await launchProviderOwnerOnWorker(
          owner,
          makeMarkerSpec(dir, markerFile),
          spawnHere,
          5_000,
          {
            decision,
            plan,
            signal: new AbortController().signal
          }
        )
        expect(hrtimeRead).toBe(true)
        const errMsg = (await errPromise).message
        if (expectedDeadline === null) {
          expect(errMsg).toContain('storage_admission_denied:deadline_exceeded')
          expect(sentRequests).toHaveLength(0)
          expect(pipeAttempted).toBe(false)
        } else {
          expect(errMsg).toContain('storage_admission_denied:canceled:test-capture')
          const spawnReq = sentRequests.find((req) => req.type === 'spawn-provider-owner')
          expect(spawnReq?.type).toBe('spawn-provider-owner')
          const emitted =
            spawnReq?.type === 'spawn-provider-owner'
              ? spawnReq.spec.storageAdmission?.deadlineHrtimeNs
              : undefined
          expect(emitted).toBe(expectedDeadline)
          expect(BigInt(emitted ?? '0')).toBeLessThanOrEqual(1_080_000_000n)
        }
        expect(spawnHere).not.toHaveBeenCalled()
        expect(existsSync(markerFile)).toBe(false)
      } finally {
        gate?.release()
        hrtimeSpy.mockRestore()
        perfSpy.mockRestore()
      }
    }
  )
})
