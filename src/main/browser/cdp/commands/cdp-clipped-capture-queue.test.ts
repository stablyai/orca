import { describe, expect, it } from 'vitest'
import {
  runSerializedClippedCapture,
  type ClippedCaptureSequence
} from './cdp-clipped-capture-queue'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const noop = (): void => {}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

function enqueue(target: object, overrides: Partial<ClippedCaptureSequence<string>>): void {
  runSerializedClippedCapture({
    target,
    isSettled: () => false,
    sendProbe: () => Promise.resolve(),
    sendCapture: () => Promise.resolve('ok'),
    onResult: noop,
    onError: noop,
    ...overrides
  })
}

describe('runSerializedClippedCapture', () => {
  it('never overlaps native clipped captures on one target even after outer timeouts', async () => {
    const target = {}
    let active = 0
    let maxActive = 0
    const events: string[] = []
    const track = <T>(label: string, d: ReturnType<typeof deferred<T>>): Promise<T> => {
      active++
      maxActive = Math.max(maxActive, active)
      events.push(`start:${label}`)
      return d.promise.finally(() => {
        active--
        events.push(`end:${label}`)
      })
    }

    let settled1 = false
    const probe1 = deferred<void>()
    let capture1Sent = false
    enqueue(target, {
      isSettled: () => settled1,
      sendProbe: () => track('p1', probe1),
      sendCapture: () => ((capture1Sent = true), Promise.resolve('c1'))
    })

    let settled2 = false
    const probe2 = deferred<void>()
    const capture2 = deferred<string>()
    enqueue(target, {
      isSettled: () => settled2,
      sendProbe: () => track('p2', probe2),
      sendCapture: () => track('c2', capture2)
    })

    await flush()
    expect(events).toEqual(['start:p1'])

    // Outer timeout fires while native probe1 is still pending.
    settled1 = true
    await flush()
    expect(events).toEqual(['start:p1'])

    probe1.resolve()
    await flush()
    expect(capture1Sent).toBe(false)
    expect(events).toEqual(['start:p1', 'end:p1', 'start:p2'])

    probe2.resolve()
    await flush()
    expect(events).toEqual(['start:p1', 'end:p1', 'start:p2', 'end:p2', 'start:c2'])

    // Capture 3 queues after capture 2 times out while native capture2 is still pending.
    settled2 = true
    const probe3 = deferred<void>()
    const capture3 = deferred<string>()
    const done3 = deferred<string>()
    enqueue(target, {
      sendProbe: () => track('p3', probe3),
      sendCapture: () => track('c3', capture3),
      onResult: done3.resolve,
      onError: done3.reject
    })

    await flush()
    expect(events).toEqual(['start:p1', 'end:p1', 'start:p2', 'end:p2', 'start:c2'])

    capture2.resolve('late-c2')
    await flush()
    expect(events.at(-1)).toBe('start:p3')

    probe3.resolve()
    await flush()
    capture3.resolve('ok-c3')
    expect(await done3.promise).toBe('ok-c3')
    expect(maxActive).toBe(1)
    expect(active).toBe(0)
  })

  it('skips timed-out queued turns, recovers from sync throws, and isolates distinct targets', async () => {
    const targetA = {}
    const targetB = {}
    const probeA1 = deferred<void>()
    const captureA1 = deferred<string>()
    const probeB1 = deferred<void>()
    let b1Started = false
    let a2Sent = false
    let a3Error: unknown = null
    const a4Done = deferred<string>()

    enqueue(targetA, { sendProbe: () => probeA1.promise, sendCapture: () => captureA1.promise })
    enqueue(targetB, { sendProbe: () => ((b1Started = true), probeB1.promise) })
    await flush()
    expect(b1Started).toBe(true)
    probeB1.resolve()

    enqueue(targetA, {
      isSettled: () => true,
      sendProbe: () => ((a2Sent = true), Promise.resolve())
    })
    enqueue(targetA, {
      sendProbe: () => {
        throw new Error('probe-boom')
      },
      onError: (err) => (a3Error = err)
    })
    enqueue(targetA, {
      sendCapture: () => Promise.resolve('a4'),
      onResult: a4Done.resolve,
      onError: a4Done.reject
    })

    probeA1.resolve()
    await flush()
    captureA1.resolve('a1')
    expect(await a4Done.promise).toBe('a4')
    expect(a2Sent).toBe(false)
    expect(a3Error instanceof Error ? a3Error.message : null).toBe('probe-boom')
  })
})
