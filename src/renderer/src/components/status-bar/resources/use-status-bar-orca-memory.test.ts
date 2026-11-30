// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OrcaAppMemoryReading } from '../../../../../shared/diagnostics/orca-app-memory-reading'
import { ORCA_APP_MEMORY_MAX_AGE_MS } from '../../../../../shared/diagnostics/orca-app-memory-reading'
import {
  STATUS_BAR_ORCA_MEMORY_POLL_MS,
  useStatusBarOrcaMemory,
  type OrcaMemorySample
} from './use-status-bar-orca-memory'
import {
  advanceFakeTime,
  installFakeOrcaMemoryApi,
  measured
} from './status-bar-orca-memory-fake-api'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

const GB = 1024 * 1024 * 1024
const MB = 1024 * 1024
let answers: (() => OrcaAppMemoryReading)[]
let api: ReturnType<typeof installFakeOrcaMemoryApi>

type Props = { enabled: boolean; panelOpen: boolean; panelSample: OrcaMemorySample | null }
type Result = ReturnType<typeof useStatusBarOrcaMemory>
const closed: Props = { enabled: true, panelOpen: false, panelSample: null }

function render(initialProps: Props, onRender: () => void = () => {}) {
  return renderHook<Result, Props>(
    (props) => {
      onRender()
      return useStatusBarOrcaMemory(props)
    },
    { initialProps }
  )
}

async function focus(): Promise<void> {
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
}

beforeEach(() => {
  vi.useFakeTimers()
  answers = []
  api = installFakeOrcaMemoryApi(() =>
    Promise.resolve(answers.shift()?.() ?? { state: 'unavailable' })
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows exactly the sample the Resources view shows, through first open, PTYs and close', async () => {
  // First open: the view shows the sample carried from its last open, so the badge does too.
  const carried = { bytes: 1.234 * GB, collectedAt: Date.now() - 60_000 }
  const hook = render({ enabled: true, panelOpen: true, panelSample: carried })
  await focus()
  expect(hook.result.current.label).toBe(formatMemoryCompact(carried.bytes))
  const fresh = { bytes: 512 * MB, collectedAt: Date.now() }
  hook.rerender({ enabled: true, panelOpen: true, panelSample: fresh })
  expect(hook.result.current.label).toBe(formatMemoryCompact(fresh.bytes))
  // PTYs tab or close: the view's last sample stays; main's answer is that same sweep.
  answers = [() => measured(fresh.bytes, fresh.collectedAt)]
  hook.rerender({ enabled: true, panelOpen: false, panelSample: fresh })
  expect(hook.result.current.label).toBe('512 MB')
  await advanceFakeTime()
  expect(api.reads).toHaveBeenCalledTimes(1)
  expect(hook.result.current.label).toBe('512 MB')
})

it('never replaces the view’s sample with an older one, or with an invalid view sample', async () => {
  const sample = { bytes: 700 * MB, collectedAt: Date.now() }
  answers = [() => measured(2 * GB, sample.collectedAt - 1)]
  const hook = render({ enabled: true, panelOpen: true, panelSample: sample })
  // A failed or empty view sample (0 MB) never shows; the badge keeps its last figure.
  hook.rerender({
    enabled: true,
    panelOpen: true,
    panelSample: { bytes: 0, collectedAt: Date.now() }
  })
  expect(hook.result.current.label).toBe('700 MB')
  hook.rerender({ ...closed })
  await focus()
  expect(api.reads).toHaveBeenCalledTimes(1)
  expect(hook.result.current.label).toBe('700 MB')
})

it('an answer that left before the view opened cannot repaint it', async () => {
  let resolve: (reading: OrcaAppMemoryReading) => void = () => {}
  api.reads.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      })
  )
  let renders = 0
  const hook = render(closed, () => renders++)
  await focus()
  const sample = { bytes: 900 * MB, collectedAt: Date.now() }
  hook.rerender({ enabled: true, panelOpen: true, panelSample: sample })
  const beforeAnswer = renders
  await act(async () => resolve(measured(3 * GB, Date.now() + 1)))
  expect(renders).toBe(beforeAnswer)
  expect(hook.result.current.label).toBe('900 MB')
  hook.rerender({ ...closed })
  expect(hook.result.current.label).toBe('900 MB')
})

it('renders again only when the rounded label changes', async () => {
  answers = [1.1, 1.12, 1.14, 1.3].map((gb) => () => measured(gb * GB))
  let renders = 0
  const hook = render(closed, () => renders++)
  await focus()
  expect(hook.result.current.label).toBe('1.1 GB')
  const afterFirst = renders
  await advanceFakeTime(2 * STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(api.reads).toHaveBeenCalledTimes(3)
  expect(renders).toBe(afterFirst)
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(hook.result.current.label).toBe('1.3 GB')
  expect(renders).toBe(afterFirst + 1)
})

it('shows nothing before the first sample or when main reports unavailable', async () => {
  answers = [() => measured(GB), () => ({ state: 'unavailable' })]
  const hook = render(closed)
  expect(hook.result.current.label).toBeNull()
  await focus()
  expect(hook.result.current.label).toBe('1.0 GB')
  await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_POLL_MS)
  expect(hook.result.current.label).toBeNull()
})

it('hides a sample once it is older than the age bound, even while the window is inactive', async () => {
  answers = [() => measured(GB)]
  const hook = render(closed)
  await focus()
  act(() => api.setActive(false))
  await advanceFakeTime(ORCA_APP_MEMORY_MAX_AGE_MS - 1)
  expect(hook.result.current.label).toBe('1.0 GB')
  await advanceFakeTime(1)
  expect(hook.result.current.label).toBeNull()
})

it('closing over a sample already past the age bound shows nothing', async () => {
  const old = { bytes: GB, collectedAt: Date.now() - ORCA_APP_MEMORY_MAX_AGE_MS - 1 }
  const hook = render({ enabled: true, panelOpen: true, panelSample: old })
  expect(hook.result.current.label).toBe('1.0 GB')
  hook.rerender(closed)
  await advanceFakeTime()
  expect(hook.result.current.label).toBeNull()
})

it('clears when turned off, and an answer from before cannot repaint', async () => {
  let resolve: (reading: OrcaAppMemoryReading) => void = () => {}
  api.reads.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      })
  )
  const hook = render({
    enabled: true,
    panelOpen: true,
    panelSample: { bytes: GB, collectedAt: Date.now() }
  })
  expect(hook.result.current.label).toBe('1.0 GB')
  hook.rerender(closed)
  await focus()
  hook.rerender({ ...closed, enabled: false })
  expect(hook.result.current.label).toBeNull()
  await act(async () => resolve(measured(3 * GB)))
  expect(hook.result.current.label).toBeNull()
})
