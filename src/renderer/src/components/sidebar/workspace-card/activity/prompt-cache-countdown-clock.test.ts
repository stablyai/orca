// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePromptCacheRemainingMs } from './prompt-cache-countdown-clock'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('retires each countdown independently and restarts after an idle period', () => {
  vi.useFakeTimers()
  const start = Date.now()
  const first = renderHook(usePromptCacheRemainingMs, { initialProps: start + 1000 })
  const second = renderHook(usePromptCacheRemainingMs, { initialProps: start + 3000 })
  act(() => vi.advanceTimersByTime(1000))
  expect(first.result.current).toBe(0)
  expect(second.result.current).toBe(2000)
  vi.setSystemTime(start - 1000)
  act(() => vi.advanceTimersByTime(1000))
  first.rerender(start + 1000)
  expect(first.result.current).toBe(0)
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(3000))
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(60000))
  first.rerender(Date.now() + 5000)
  expect(first.result.current).toBe(5000)
  expect(vi.getTimerCount()).toBe(1)
  first.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('stays idle for past deadlines and reconciles expiry on visibility resume', () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  const timer = renderHook(usePromptCacheRemainingMs, { initialProps: Date.now() - 1 })
  expect(timer.result.current).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  timer.rerender(Date.now() + 5000)
  visibility.mockReturnValue('hidden')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(6000))
  visibility.mockReturnValue('visible')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(timer.result.current).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
