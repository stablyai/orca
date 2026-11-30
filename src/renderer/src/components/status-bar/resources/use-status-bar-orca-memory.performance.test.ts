// @vitest-environment happy-dom
// Perf contract: the status bar's Orca figure reads only while the window is active and Resources
// is closed, on focus and every 2 minutes, and keeps no timer otherwise.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS,
  STATUS_BAR_ORCA_MEMORY_POLL_MS,
  useStatusBarOrcaMemory
} from './use-status-bar-orca-memory'
import { advanceFakeTime, installFakeOrcaMemoryApi } from './status-bar-orca-memory-fake-api'

const GB = 1024 * 1024 * 1024
let api: ReturnType<typeof installFakeOrcaMemoryApi>

type Props = { enabled: boolean; panelOpen: boolean; panelMemory: number | null }
const closed: Props = { enabled: true, panelOpen: false, panelMemory: null }

beforeEach(() => {
  vi.useFakeTimers()
  api = installFakeOrcaMemoryApi(() => Promise.resolve(2 * GB))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('never subscribes, reads or keeps a timer while disabled', async () => {
  renderHook(() => useStatusBarOrcaMemory({ ...closed, enabled: false }))
  await advanceFakeTime(10 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.activeListeners).toBe(0)
  expect(api.reads).toHaveBeenCalledTimes(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('reads on focus and every 2 minutes only while active, with no timer while blurred', async () => {
  renderHook(() => useStatusBarOrcaMemory(closed))
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(0)
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
  await advanceFakeTime(3 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(4)
  act(() => api.setActive(false))
  expect(vi.getTimerCount()).toBe(0)
  await advanceFakeTime(10 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(4)
})

it('reads once when focus flaps inside the event gap', async () => {
  renderHook(() => useStatusBarOrcaMemory(closed))
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  for (let i = 0; i < 20; i++) {
    act(() => api.setActive(false))
    act(() => api.setActive(true))
    await advanceFakeTime(500)
  }
  expect(api.reads).toHaveBeenCalledTimes(1)
  act(() => api.setActive(false))
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
  act(() => api.setActive(true))
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(2)
})

it('reads nothing and keeps no timer while Resources is open, and resumes once it closes', async () => {
  const hook = renderHook((props: Props) => useStatusBarOrcaMemory(props), {
    initialProps: { enabled: true, panelOpen: true, panelMemory: 1.5 * GB }
  })
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime(5 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(0)
  expect(vi.getTimerCount()).toBe(0)
  hook.rerender({ enabled: true, panelOpen: false, panelMemory: 1.5 * GB })
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
})

it('hovering reads while active and closed, never while blurred', async () => {
  const hook = renderHook(() => useStatusBarOrcaMemory(closed))
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(0)
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(2)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(2)
})

it('turning it off live or unmounting drops the subscription and the timer', async () => {
  const hook = renderHook((props: Props) => useStatusBarOrcaMemory(props), {
    initialProps: closed
  })
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  hook.rerender({ ...closed, enabled: false })
  await advanceFakeTime()
  expect(api.activeListeners).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  await advanceFakeTime(10 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(1)
  hook.rerender(closed)
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  hook.unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(api.activeListeners).toBe(0)
})
