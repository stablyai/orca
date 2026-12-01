// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acquireResourceViewLease,
  callResourceViewLease,
  LEASE_ACK_TIMEOUT_MS,
  nextResourceViewLeaseSequence
} from './resource-view-lease-acquisition'

function stubLease(setResourceViewActive: unknown) {
  vi.stubGlobal('api', { memory: { setResourceViewActive } })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('nextResourceViewLeaseSequence', () => {
  it('only ever increases, from 1', () => {
    const first = nextResourceViewLeaseSequence()
    const second = nextResourceViewLeaseSequence()
    expect(first).toBeGreaterThanOrEqual(1)
    expect(second).toBe(first + 1)
  })
})

describe('callResourceViewLease', () => {
  it('rejects instead of throwing for a missing, non-callable or throwing bridge', async () => {
    for (const method of [
      undefined,
      'not a function',
      () => {
        throw new Error('bridge broke')
      }
    ]) {
      stubLease(method)
      await expect(callResourceViewLease(true, 1)).rejects.toBeInstanceOf(Error)
    }
  })

  it('passes the answer through', async () => {
    stubLease(vi.fn(() => Promise.resolve(true)))
    await expect(callResourceViewLease(true, 1)).resolves.toBe(true)
  })
})

describe('acquireResourceViewLease', () => {
  it('confirms once on an explicit yes', async () => {
    stubLease(vi.fn(() => Promise.resolve(true)))
    const onConfirmed = vi.fn()
    acquireResourceViewLease(onConfirmed, nextResourceViewLeaseSequence)
    await vi.advanceTimersByTimeAsync(LEASE_ACK_TIMEOUT_MS * 3)
    expect(onConfirmed).toHaveBeenCalledTimes(1)
  })

  it('makes at most three attempts on refusal, each with a newer sequence', async () => {
    const send = vi.fn((_active: boolean, _sequence: number) => Promise.resolve(false))
    stubLease(send)
    const onConfirmed = vi.fn()
    acquireResourceViewLease(onConfirmed, nextResourceViewLeaseSequence)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).toHaveBeenCalledTimes(3)
    const sequences = send.mock.calls.map(([, sequence]) => sequence)
    expect(sequences[1]).toBeGreaterThan(sequences[0])
    expect(sequences[2]).toBeGreaterThan(sequences[1])
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancel stops retries and drops a reply that comes later', async () => {
    let answer: (accepted: boolean) => void = () => {}
    stubLease(
      vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            answer = resolve
          })
      )
    )
    const onConfirmed = vi.fn()
    const cancel = acquireResourceViewLease(onConfirmed, nextResourceViewLeaseSequence)
    cancel()
    answer(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a late yes to the last attempt still confirms, so main and the panel agree', async () => {
    const answers: ((accepted: boolean) => void)[] = []
    const send = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve)
        })
    )
    stubLease(send)
    const onConfirmed = vi.fn()
    acquireResourceViewLease(onConfirmed, nextResourceViewLeaseSequence)
    // All three attempts time out with no reply.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).toHaveBeenCalledTimes(3)
    // An older attempt's late yes: a newer one was sent, so it decides nothing.
    answers[1](true)
    await vi.advanceTimersByTimeAsync(0)
    expect(onConfirmed).not.toHaveBeenCalled()
    answers[2](true)
    await vi.advanceTimersByTimeAsync(0)
    expect(onConfirmed).toHaveBeenCalledTimes(1)
  })

  it('a late yes during the wait before a retry confirms and sends no retry', async () => {
    const answers: ((accepted: boolean) => void)[] = []
    const send = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve)
        })
    )
    stubLease(send)
    const onConfirmed = vi.fn()
    acquireResourceViewLease(onConfirmed, nextResourceViewLeaseSequence)
    await vi.advanceTimersByTimeAsync(LEASE_ACK_TIMEOUT_MS)
    answers[0](true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onConfirmed).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
