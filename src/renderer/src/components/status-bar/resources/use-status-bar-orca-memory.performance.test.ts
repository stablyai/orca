// @vitest-environment happy-dom
// Perf contract: the status bar's Orca figure reads only while the window is active and the
// Resources view is hidden, on focus, hover and every 2 minutes; otherwise it starts nothing.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS,
  STATUS_BAR_ORCA_MEMORY_POLL_MS,
  useStatusBarOrcaMemory,
  type OrcaMemorySample
} from './use-status-bar-orca-memory'
import {
  advanceFakeTime,
  installFakeOrcaMemoryApi,
  measured
} from './status-bar-orca-memory-fake-api'

const GB = 1024 * 1024 * 1024
let api: ReturnType<typeof installFakeOrcaMemoryApi>

type Props = { enabled: boolean; panelOpen: boolean; panelSample: OrcaMemorySample | null }
type Result = ReturnType<typeof useStatusBarOrcaMemory>
const closed: Props = { enabled: true, panelOpen: false, panelSample: null }

function render(initialProps: Props = closed) {
  return renderHook<Result, Props>((props) => useStatusBarOrcaMemory(props), { initialProps })
}

beforeEach(() => {
  vi.useFakeTimers()
  api = installFakeOrcaMemoryApi(() => Promise.resolve(measured(2 * GB)))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('never subscribes, reads or keeps a timer while disabled', async () => {
  render({ ...closed, enabled: false })
  await advanceFakeTime(10 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.activeListeners).toBe(0)
  expect(api.reads).toHaveBeenCalledTimes(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('reads on focus and every 2 minutes only while active; blurred keeps only the age timer', async () => {
  const hook = render()
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(0)
  act(() => api.setActive(true))
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
  await advanceFakeTime(3 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(4)
  act(() => api.setActive(false))
  // Only the timeout that hides the shown figure once it ages out.
  expect(vi.getTimerCount()).toBe(1)
  await advanceFakeTime(10 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(4)
  // The age timer re-arms from the newest sample, then hides it; nothing is left after that.
  await advanceFakeTime()
  expect(hook.result.current.label).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('reads once when focus flaps inside the event gap', async () => {
  render()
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

it('reads nothing while the Resources view is visible, and resumes once it is hidden', async () => {
  const sample = { bytes: 1.5 * GB, collectedAt: Date.now() }
  const hook = render({ enabled: true, panelOpen: true, panelSample: sample })
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime(5 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(0)
  hook.rerender({ enabled: true, panelOpen: false, panelSample: sample })
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
})

it('a hover reads only while the window is active, and never inside the event gap', async () => {
  const hook = render()
  await advanceFakeTime()
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(0)
  act(() => api.setActive(true))
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(2)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(2)
  act(() => api.setActive(false))
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
  act(() => hook.result.current.onLookedAt())
  expect(api.reads).toHaveBeenCalledTimes(2)
})

it('turning it off live or unmounting drops the subscription and every timer', async () => {
  const hook = render()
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
