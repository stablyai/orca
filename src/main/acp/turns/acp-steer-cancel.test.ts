import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpSteerCancel } from './acp-steer-cancel'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'

function createSteerCancel(cancelGraceMs = 500) {
  const timeouts: string[] = []
  let cancels = 0
  const deps = {
    connection: {
      cancel: () => {
        cancels += 1
        return Promise.resolve()
      }
    },
    agentName: 'TestAgent',
    cancelGraceMs,
    onCancelTimeout: (reason: string) => {
      timeouts.push(reason)
    }
  } as unknown as AcpStructuredTurnsDeps
  const steerCancel = new AcpSteerCancel<string>(deps, () => true)
  return { steerCancel, timeouts, cancels: () => cancels }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AcpSteerCancel timeout lifecycle', () => {
  it('clears an armed steer timeout when a stop cancel supersedes it', () => {
    vi.useFakeTimers()
    const { steerCancel, timeouts, cancels } = createSteerCancel(500)

    steerCancel.request('send-1', 'steer', () => true)
    steerCancel.request('send-1', 'stop', () => true)
    vi.advanceTimersByTime(1_000)

    expect(cancels()).toBe(1)
    expect(timeouts).toEqual([])
    expect(steerCancel.is('recycling')).toBe(false)
  })

  it('clears an armed steer timeout when a close cancel supersedes it', () => {
    vi.useFakeTimers()
    const { steerCancel, timeouts } = createSteerCancel(500)

    steerCancel.request('send-1', 'steer', () => true)
    steerCancel.request('send-1', 'close', () => true)
    vi.advanceTimersByTime(1_000)

    expect(timeouts).toEqual([])
    expect(steerCancel.is('recycling')).toBe(false)
  })

  it('does not arm a steer timeout when a stop cancel is already active', () => {
    vi.useFakeTimers()
    const { steerCancel, timeouts } = createSteerCancel(500)

    steerCancel.request('send-1', 'stop', () => true)
    steerCancel.request('send-1', 'steer', () => true)
    vi.advanceTimersByTime(1_000)

    expect(timeouts).toEqual([])
    expect(steerCancel.is('recycling')).toBe(false)
  })

  it('does not arm a steer timeout when a close cancel is already active', () => {
    vi.useFakeTimers()
    const { steerCancel, timeouts } = createSteerCancel(500)

    steerCancel.request('send-1', 'close', () => true)
    steerCancel.request('send-1', 'steer', () => true)
    vi.advanceTimersByTime(1_000)

    expect(timeouts).toEqual([])
    expect(steerCancel.is('recycling')).toBe(false)
  })

  it('still times out and marks recycling for an un-superseded steer cancel', () => {
    vi.useFakeTimers()
    const { steerCancel, timeouts } = createSteerCancel(500)

    steerCancel.request('send-1', 'steer', () => true)
    vi.advanceTimersByTime(500)

    expect(timeouts).toEqual(['TestAgent did not answer cancellation'])
    expect(steerCancel.is('recycling')).toBe(true)
  })
})
