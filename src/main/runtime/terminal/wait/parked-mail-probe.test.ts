import { afterEach, describe, expect, it, vi } from 'vitest'
import { ParkedMailProbe } from './parked-mail-probe'

afterEach(() => {
  vi.useRealTimers()
})

describe('ParkedMailProbe', () => {
  it('reports exhaustion once and can be armed again', async () => {
    vi.useFakeTimers()
    const attempt = vi.fn(() => true)
    const exhausted = vi.fn()
    const probe = new ParkedMailProbe({ attempt, exhausted, delaysMs: [1_000, 2_000] })

    probe.arm('pty')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(exhausted).toHaveBeenCalledTimes(1)

    probe.arm('pty')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(attempt).toHaveBeenCalledTimes(3)
  })

  it('forget invalidates an in-flight attempt', async () => {
    vi.useFakeTimers()
    let resolveAttempt: (value: boolean) => void = () => undefined
    const attempt = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAttempt = resolve
        })
    )
    const exhausted = vi.fn()
    const probe = new ParkedMailProbe({ attempt, exhausted, delaysMs: [1_000, 2_000] })

    probe.arm('pty')
    await vi.advanceTimersByTimeAsync(1_000)
    probe.forget('pty')
    resolveAttempt(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(attempt).toHaveBeenCalledTimes(1)
    expect(exhausted).not.toHaveBeenCalled()

    probe.arm('pty')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(attempt).toHaveBeenCalledTimes(2)
  })

  it('a new arm during a forgotten attempt starts when that attempt settles', async () => {
    vi.useFakeTimers()
    const resolvers: ((value: boolean) => void)[] = []
    const attempt = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const probe = new ParkedMailProbe({ attempt, delaysMs: [1_000, 2_000] })

    probe.arm('pty')
    await vi.advanceTimersByTimeAsync(1_000)
    probe.forget('pty')
    probe.arm('pty')
    expect(attempt).toHaveBeenCalledTimes(1)

    resolvers[0](true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(attempt).toHaveBeenCalledTimes(2)
  })

  it('forget cancels the chain', async () => {
    vi.useFakeTimers()
    const attempt = vi.fn(() => true)
    const probe = new ParkedMailProbe({ attempt, delaysMs: [1_000, 2_000] })

    probe.arm('pty')
    probe.forget('pty')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(attempt).not.toHaveBeenCalled()
  })
})
