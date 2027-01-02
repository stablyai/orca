import { afterEach, describe, expect, it, vi } from 'vitest'
import { inProcessWorker } from './in-process-worker.test-fixture'
import { LazyWorkerThreadHost } from './lazy-worker-thread-host'
import { WorkerThreadRequestQueue } from './worker-thread-request-queue'
import type { WorkerRequestTransport } from './worker-thread-transport'

type Request = { id: number; name: string }
type Response = { id: number; name: string }

function isRequest(value: unknown): value is Request {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'number' &&
    'name' in value &&
    typeof value.name === 'string'
  )
}

function isCloseMessage(value: unknown): value is { type: 'close' } {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'close'
}

type ControlledWorker = {
  received: string[]
  closeMessages: number
  terminateCalls: number
  finishRetirement: () => void
  rejectTerminate: (error: Error) => void
}

function createControlledWorkers(): {
  factory: () => WorkerRequestTransport
  workers: ControlledWorker[]
} {
  const workers: ControlledWorker[] = []
  const factory = (): WorkerRequestTransport => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    let exited = false
    let resolveTerminate: ((code: number) => void) | null = null
    let rejectTerminatePending: ((error: Error) => void) | null = null
    const emit = (event: string, arg: unknown): void => {
      for (const listener of Array.from(listeners.get(event) ?? [])) {
        listener(arg)
      }
    }
    const finishRetirement = (): void => {
      if (exited) {
        return
      }
      exited = true
      emit('exit', 0)
      const resolve = resolveTerminate
      resolveTerminate = null
      rejectTerminatePending = null
      resolve?.(0)
    }
    const rejectTerminate = (error: Error): void => {
      const reject = rejectTerminatePending
      resolveTerminate = null
      rejectTerminatePending = null
      reject?.(error)
    }
    const state: ControlledWorker = {
      received: [],
      closeMessages: 0,
      terminateCalls: 0,
      finishRetirement,
      rejectTerminate
    }
    workers.push(state)
    const transport: WorkerRequestTransport = {
      on(event: string | symbol, listener: (...args: unknown[]) => void) {
        const key = String(event)
        const set = listeners.get(key) ?? new Set()
        set.add(listener)
        listeners.set(key, set)
        return transport
      },
      off(event: string | symbol, listener: (...args: unknown[]) => void) {
        listeners.get(String(event))?.delete(listener)
        return transport
      },
      removeAllListeners() {
        listeners.clear()
        return transport
      },
      unref() {},
      postMessage(request: unknown) {
        if (isCloseMessage(request)) {
          state.closeMessages += 1
          return
        }
        if (!isRequest(request)) {
          throw new Error('Unexpected worker request payload')
        }
        state.received.push(request.name)
        queueMicrotask(() => {
          if (!exited) {
            emit('message', { id: request.id, name: request.name })
          }
        })
      },
      terminate() {
        state.terminateCalls += 1
        return new Promise<number>((resolve, reject) => {
          if (exited) {
            resolve(0)
            return
          }
          resolveTerminate = resolve
          rejectTerminatePending = reject
        })
      }
    }
    return transport
  }
  return { factory, workers }
}

describe('WorkerThreadRequestQueue abortWhileQueuedOnly', () => {
  it('withdraws only the queued call; the running one finishes on the same worker', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { factory, controls } = inProcessWorker<Request>(async (request) => {
      if (request.name === 'running') {
        await gate
      }
      return { id: request.id, name: request.name }
    })
    const queue = new WorkerThreadRequestQueue<Request, Response>({
      factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 3,
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })
    const deadline = new AbortController()
    const running = queue.dispatch(
      (id) => ({ id, name: 'running' }),
      10_000,
      deadline.signal,
      undefined,
      true
    )
    const queued = queue.dispatch(
      (id) => ({ id, name: 'queued' }),
      10_000,
      deadline.signal,
      undefined,
      true
    )
    const queuedOutcome = queued.then(
      () => 'resolved',
      () => 'rejected'
    )

    deadline.abort(new Error('deadline'))
    expect(await queuedOutcome).toBe('rejected')
    release()
    await expect(running).resolves.toMatchObject({ name: 'running' })

    const after = await queue.dispatch((id) => ({ id, name: 'after' }), 10_000)
    expect(after.name).toBe('after')
    expect(controls.spawned).toBe(1)
    queue.dispose()
  })

  it('releases queue capacity immediately on abort and preserves FIFO order of interleaved survivors', async () => {
    const gate = Promise.withResolvers<void>()
    const executed: string[] = []
    const { factory } = inProcessWorker<Request>(async (request) => {
      executed.push(request.name)
      if (request.name === 'active') {
        await gate.promise
      }
      return { id: request.id, name: request.name }
    })
    const queue = new WorkerThreadRequestQueue<Request, Response>({
      factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 3,
      queueCap: { maxQueuedCalls: 4, describeFull: (req) => `full:${req.name}` },
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })
    const active = queue.dispatch((id) => ({ id, name: 'active' }), 10_000)
    const cancelA = new AbortController()
    const cancelB = new AbortController()
    const s1 = queue.dispatch((id) => ({ id, name: 's1' }), 10_000)
    const droppedA = queue.dispatch(
      (id) => ({ id, name: 'dropA' }),
      10_000,
      cancelA.signal,
      undefined,
      true
    )
    const s2 = queue.dispatch((id) => ({ id, name: 's2' }), 10_000)
    const droppedB = queue.dispatch(
      (id) => ({ id, name: 'dropB' }),
      10_000,
      cancelB.signal,
      undefined,
      true
    )

    // Queue is at cap (4); cancelling two calls must free two slots synchronously.
    await expect(queue.dispatch((id) => ({ id, name: 'overflow' }), 10_000)).rejects.toThrow(
      'full:overflow'
    )
    cancelA.abort(new Error('cancel A'))
    cancelB.abort(new Error('cancel B'))
    await expect(droppedA).rejects.toThrow('cancel A')
    await expect(droppedB).rejects.toThrow('cancel B')

    const s3 = queue.dispatch((id) => ({ id, name: 's3' }), 10_000)
    const s4 = queue.dispatch((id) => ({ id, name: 's4' }), 10_000)
    gate.resolve()
    await expect(Promise.all([active, s1, s2, s3, s4])).resolves.toMatchObject([
      { name: 'active' },
      { name: 's1' },
      { name: 's2' },
      { name: 's3' },
      { name: 's4' }
    ])
    expect(executed).toEqual(['active', 's1', 's2', 's3', 's4'])
    queue.dispose()
  })
})

describe('WorkerThreadRequestQueue retirement wait', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits for a retiring worker, preserves queued order, and runs on the new worker', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { factory, workers } = createControlledWorkers()
    const queue = new WorkerThreadRequestQueue<Request, Response>({
      name: 'test-db',
      factory,
      idleTeardownMs: 1_000,
      maxConsecutiveDeaths: 2,
      awaitRetirement: true,
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })

    await expect(queue.dispatch((id) => ({ id, name: 'warmup' }), 10_000)).resolves.toMatchObject({
      name: 'warmup'
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(queue.isRetiring).toBe(true)

    const settled: string[] = []
    const first = queue.dispatch((id) => ({ id, name: 'first' }), 10_000)
    const second = queue.dispatch((id) => ({ id, name: 'second' }), 10_000)
    const third = queue.dispatch((id) => ({ id, name: 'third' }), 10_000)
    for (const call of [first, second, third]) {
      void call.then((response) => settled.push(response.name))
    }

    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).toEqual([])
    expect(workers).toHaveLength(1)

    workers[0].finishRetirement()
    await expect(Promise.all([first, second, third])).resolves.toEqual([
      { id: 2, name: 'first' },
      { id: 3, name: 'second' },
      { id: 4, name: 'third' }
    ])
    expect(workers).toHaveLength(2)
    expect(workers[1].received).toEqual(['first', 'second', 'third'])
    expect(warn).not.toHaveBeenCalled()
    queue.dispose()
  })

  it('closes gracefully without terminate() and clears the fallback timer on exit', async () => {
    vi.useFakeTimers()
    const { factory, workers } = createControlledWorkers()
    const queue = new WorkerThreadRequestQueue<Request, Response>({
      name: 'graceful-db',
      factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 2,
      awaitRetirement: true,
      gracefulClose: {
        timeoutMs: 2_000,
        requestClose: (worker) => worker.postMessage({ type: 'close' })
      },
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })

    await expect(queue.dispatch((id) => ({ id, name: 'warmup' }), 10_000)).resolves.toMatchObject({
      name: 'warmup'
    })
    queue.dispose()
    expect(workers[0].closeMessages).toBe(1)
    expect(workers[0].terminateCalls).toBe(0)
    expect(queue.isRetiring).toBe(true)

    workers[0].finishRetirement()
    await queue.retired()
    expect(queue.isRetiring).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(workers[0].terminateCalls).toBe(0)
  })

  it('falls back to terminate() after timeoutMs or immediately when requestClose throws', async () => {
    vi.useFakeTimers()
    const hung = createControlledWorkers()
    const hungQueue = new WorkerThreadRequestQueue<Request, Response>({
      name: 'hung-db',
      factory: hung.factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 2,
      awaitRetirement: true,
      gracefulClose: {
        timeoutMs: 2_000,
        requestClose: (worker) => worker.postMessage({ type: 'close' })
      },
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })

    await hungQueue.dispatch((id) => ({ id, name: 'warmup' }), 10_000)
    hungQueue.dispose()
    expect(hung.workers[0].closeMessages).toBe(1)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(hung.workers[0].terminateCalls).toBe(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(hung.workers[0].terminateCalls).toBe(1)
    hung.workers[0].finishRetirement()
    await hungQueue.retired()
    expect(hungQueue.isRetiring).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    const throwing = createControlledWorkers()
    const throwingQueue = new WorkerThreadRequestQueue<Request, Response>({
      name: 'throwing-db',
      factory: throwing.factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 2,
      awaitRetirement: true,
      gracefulClose: {
        timeoutMs: 2_000,
        requestClose: () => {
          throw new Error('close failed')
        }
      },
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })

    await throwingQueue.dispatch((id) => ({ id, name: 'warmup' }), 10_000)
    throwingQueue.dispose()
    expect(throwing.workers[0].terminateCalls).toBe(1)
    throwing.workers[0].finishRetirement()
    await throwingQueue.retired()
    expect(throwingQueue.isRetiring).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('recovers strictRetirement once a worker whose terminate() rejected later emits exit', async () => {
    const { factory, workers } = createControlledWorkers()
    const responses: Response[] = []
    const host = new LazyWorkerThreadHost<Response>({
      name: 'strict-db',
      factory,
      idleTeardownMs: 60_000,
      onMessage: (response) => responses.push(response),
      onError: () => {},
      onExit: () => {},
      isIdle: () => true,
      onUnavailable: () => {},
      awaitRetirement: true,
      strictRetirement: true
    })

    const firstWorker = host.ensure()
    expect(firstWorker).not.toBeNull()
    expect(workers).toHaveLength(1)

    host.destroy()
    workers[0].rejectTerminate(new Error('terminate failed'))
    await expect(host.retired()).rejects.toThrow('terminate failed')
    expect(host.isRetiring).toBe(true)
    expect(host.ensure()).toBeNull()

    workers[0].finishRetirement()
    expect(host.isRetiring).toBe(false)
    await expect(host.retired()).resolves.toBeUndefined()

    const secondWorker = host.ensure()
    expect(secondWorker).not.toBeNull()
    expect(workers).toHaveLength(2)
    secondWorker?.postMessage({ id: 1, name: 'after-recovery' })
    await Promise.resolve()
    expect(responses).toEqual([{ id: 1, name: 'after-recovery' }])

    host.destroy()
    workers[1].finishRetirement()
  })
})
