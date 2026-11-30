// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  STATUS_BAR_ORCA_MEMORY_POLL_MS,
  useStatusBarOrcaMemory
} from './use-status-bar-orca-memory'
import { advanceFakeTime, installFakeOrcaMemoryApi } from './status-bar-orca-memory-fake-api'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

const GB = 1024 * 1024 * 1024
let answers: (number | null)[]
let api: ReturnType<typeof installFakeOrcaMemoryApi>

type Props = { enabled: boolean; panelOpen: boolean; panelMemory: number | null }
const closed: Props = { enabled: true, panelOpen: false, panelMemory: null }

beforeEach(() => {
  vi.useFakeTimers()
  answers = []
  api = installFakeOrcaMemoryApi(() => Promise.resolve(answers.shift() ?? null))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows exactly the panel’s Orca figure while Resources is open, and keeps it after closing', async () => {
  const panelMemory = 1.234 * GB
  // After a sweep, main answers with that sweep's value.
  answers = [0.5 * GB]
  const hook = renderHook((props: Props) => useStatusBarOrcaMemory(props), {
    initialProps: { enabled: true, panelOpen: true, panelMemory }
  })
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  // The panel row renders formatMemoryCompact(snapshot.app.memory) for the same snapshot.
  expect(hook.result.current.label).toBe(formatMemoryCompact(panelMemory))
  hook.rerender({ enabled: true, panelOpen: true, panelMemory: 0.5 * GB })
  expect(hook.result.current.label).toBe(formatMemoryCompact(0.5 * GB))
  hook.rerender({ enabled: true, panelOpen: false, panelMemory: 0.5 * GB })
  expect(hook.result.current.label).toBe('512 MB')
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
  expect(hook.result.current.label).toBe('512 MB')
})

it('renders again only when the rounded label changes', async () => {
  answers = [1.1 * GB, 1.12 * GB, 1.14 * GB, 1.3 * GB]
  let renders = 0
  const hook = renderHook(() => {
    renders++
    return useStatusBarOrcaMemory(closed)
  })
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  expect(hook.result.current.label).toBe('1.1 GB')
  const afterFirst = renders
  await advanceFakeTime(2 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(3)
  expect(renders).toBe(afterFirst)
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(hook.result.current.label).toBe('1.3 GB')
  expect(renders).toBe(afterFirst + 1)
})

it('shows nothing before the first reading or for an unusable one', async () => {
  answers = [null, Number.NaN, 0]
  const hook = renderHook(() => useStatusBarOrcaMemory(closed))
  expect(hook.result.current.label).toBeNull()
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime(2 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(3)
  expect(hook.result.current.label).toBeNull()
})

it('clears when turned off, and an answer from before cannot repaint', async () => {
  let resolve: (bytes: number) => void = () => {}
  api.reads.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      })
  )
  const hook = renderHook((props: Props) => useStatusBarOrcaMemory(props), {
    initialProps: { enabled: true, panelOpen: true, panelMemory: GB }
  })
  expect(hook.result.current.label).toBe('1.0 GB')
  hook.rerender(closed)
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
  hook.rerender({ ...closed, enabled: false })
  expect(hook.result.current.label).toBeNull()
  await act(async () => resolve(3 * GB))
  expect(hook.result.current.label).toBeNull()
})
