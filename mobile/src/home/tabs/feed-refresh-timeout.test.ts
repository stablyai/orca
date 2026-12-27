import { afterEach, describe, expect, it, vi } from 'vitest'
import { withRefreshTimeout } from './feed-refresh-timeout'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('withRefreshTimeout', () => {
  it('resolves settled when task finishes before timeout and clears the timer', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    let resolveTask: (() => void) | undefined
    const task = new Promise<void>((resolve) => {
      resolveTask = resolve
    })

    const outcomePromise = withRefreshTimeout(task, 5_000)
    expect(vi.getTimerCount()).toBe(1)

    resolveTask?.()
    const outcome = await outcomePromise

    expect(outcome).toBe('settled')
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resolves settled without rejecting when task rejects before timeout', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    let rejectTask: ((reason?: unknown) => void) | undefined
    const task = new Promise<void>((_resolve, reject) => {
      rejectTask = reject
    })

    const outcomePromise = withRefreshTimeout(task, 5_000)
    rejectTask?.(new Error('relay disconnected'))
    const outcome = await outcomePromise

    expect(outcome).toBe('settled')
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resolves timed_out after the 8s default timeout when task hangs', async () => {
    vi.useFakeTimers()
    const hungTask = new Promise<void>(() => {})

    const outcomePromise = withRefreshTimeout(hungTask)
    await vi.advanceTimersByTimeAsync(7_999)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(1)
    await expect(outcomePromise).resolves.toBe('timed_out')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('swallows late rejections after timeout without unhandledRejection', async () => {
    vi.useFakeTimers()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      let rejectHungTask: ((reason?: unknown) => void) | undefined
      const hungTask = new Promise<void>((_resolve, reject) => {
        rejectHungTask = reject
      })

      const outcomePromise = withRefreshTimeout(hungTask, 2_000)
      await vi.advanceTimersByTimeAsync(2_000)
      await expect(outcomePromise).resolves.toBe('timed_out')

      rejectHungTask?.(new Error('late relay timeout error'))
      await Promise.resolve()
      await Promise.resolve()

      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('swallows late resolution after timeout cleanly', async () => {
    vi.useFakeTimers()
    let resolveHungTask: ((value: string) => void) | undefined
    const hungTask = new Promise<string>((resolve) => {
      resolveHungTask = resolve
    })

    const outcomePromise = withRefreshTimeout(hungTask, 1_500)
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(outcomePromise).resolves.toBe('timed_out')

    resolveHungTask?.('late ok')
    await Promise.resolve()
    expect(vi.getTimerCount()).toBe(0)
  })
})
