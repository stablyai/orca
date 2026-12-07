import { describe, expect, it } from 'vitest'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import {
  WorkerTerminalReleaseSingleFlight,
  type WorkerTerminalReleaseFlight
} from './worker-terminal-release-single-flight'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flight only keys on runtime identity.
const runtime = {} as WorkerTerminalReleaseRuntime

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, resolve, reject }
}

describe('release flights per resource', () => {
  it('joins the same generation and queues a newer one behind it', async () => {
    const flights = new WorkerTerminalReleaseSingleFlight<string>()
    const head = deferred<string>()
    const started: string[] = []
    const a = flights.enqueue(runtime, 'key', 0, 'interactive', () => {
      started.push('a')
      return head.promise
    })
    const joined = flights.enqueue(runtime, 'key', 0, 'recovery', () => Promise.resolve('x'))
    const seen: { queued?: WorkerTerminalReleaseFlight } = {}
    const b = flights.enqueue(runtime, 'key', 1, 'interactive', (flight) => {
      seen.queued = flight
      started.push('b')
      return Promise.resolve('b')
    })

    expect([a.role, joined.role, b.role]).toEqual(['leader', 'joiner', 'leader'])
    expect(joined.promise).toBe(a.promise)
    expect(started).toEqual(['a'])
    head.reject(new Error('archive_failed'))
    // A failed head never wedges the queue.
    await expect(a.promise).rejects.toThrow('archive_failed')
    await expect(b.promise).resolves.toBe('b')
    expect(started).toEqual(['a', 'b'])
    expect(seen.queued).toMatchObject({
      queued: true,
      servedGeneration: 1,
      recoveryRequested: false
    })
  })

  it('lets a newer generation share a flight whose close was invoked', async () => {
    const flights = new WorkerTerminalReleaseSingleFlight<string>()
    const close = deferred<string>()
    const seen: { head?: WorkerTerminalReleaseFlight } = {}
    const a = flights.enqueue(runtime, 'key', 0, 'interactive', (flight) => {
      seen.head = flight
      return close.promise
    })
    seen.head?.markAccepted()

    const b = flights.enqueue(runtime, 'key', 2, 'recovery', () => Promise.resolve('b'))

    expect(b.role).toBe('joiner')
    expect(b.promise).toBe(a.promise)
    expect(seen.head).toMatchObject({ servedGeneration: 2, recoveryRequested: true })
    close.resolve('closed')
    await expect(b.promise).resolves.toBe('closed')
  })
})
