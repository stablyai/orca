import { afterEach, describe, expect, it, vi } from 'vitest'
import { inProcessWorker } from './in-process-worker.test-fixture'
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

function createControlledWorkers(): {
  factory: () => WorkerRequestTransport
  workers: {
    received: string[]
    finishRetirement: () => void
  }[]
} {
  const workers: { received: string[]; finishRetirement: () => void }[] = []
  const factory = (): WorkerRequestTransport => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const received: string[] = []
    let exited = false
    let resolveTerminate: ((code: number) => void) | null = null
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
      resolveTerminate?.(0)
    }
    workers.push({ received, finishRetirement })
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
        if (!isRequest(request)) {
          throw new Error('Unexpected worker request payload')
        }
        received.push(request.name)
        queueMicrotask(() => {
          if (!exited) {
            emit('message', { id: request.id, name: request.name })
          }
        })
      },
      terminate() {
        return new Promise<number>((resolve) => {
          if (exited) {
            resolve(0)
            return
          }
          resolveTerminate = resolve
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

  it('falls back to the unavailable error after the wait bound and logs once', async () => {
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

    await queue.dispatch((id) => ({ id, name: 'warmup' }), 10_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(queue.isRetiring).toBe(true)

    const outcomes: string[] = []
    const first = queue
      .dispatch((id) => ({ id, name: 'first' }), 10_000)
      .then(
        () => outcomes.push('resolved:first'),
        (error: Error) => outcomes.push(`rejected:${error.message}`)
      )
    const second = queue
      .dispatch((id) => ({ id, name: 'second' }), 10_000)
      .then(
        () => outcomes.push('resolved:second'),
        (error: Error) => outcomes.push(`rejected:${error.message}`)
      )

    await vi.advanceTimersByTimeAsync(1_999)
    expect(outcomes).toEqual([])
    expect(warn).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await Promise.all([first, second])
    expect(outcomes).toEqual([
      'rejected:previous worker still exiting',
      'rejected:previous worker still exiting'
    ])
    expect(workers).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('test-db')
    expect(String(warn.mock.calls[0]?.[0])).toContain('2')

    workers[0].finishRetirement()
    await Promise.resolve()
    expect(workers).toHaveLength(1)
    queue.dispose()
  })
})
