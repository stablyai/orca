import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcRow } from './process-index'
import { readExecutableNames } from './host-process-index'

const { readlink } = vi.hoisted(() => ({ readlink: vi.fn<(path: string) => Promise<string>>() }))
vi.mock('node:fs/promises', () => ({ readlink, access: vi.fn(), constants: {} }))

const rowsOf = (count: number): ProcRow[] =>
  Array.from({ length: count }, (_, i) => ({ pid: i + 1, ppid: 0, cpu: 0, memory: 1 }))

beforeEach(() => {
  vi.useFakeTimers()
  readlink.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

it('names a large tree with only a few reads open at once', async () => {
  let open = 0
  let mostOpen = 0
  readlink.mockImplementation(async (path) => {
    mostOpen = Math.max(mostOpen, ++open)
    await Promise.resolve()
    open -= 1
    return `/opt/bin/tool-${path.split('/')[2]}`
  })
  const rows = rowsOf(1_000)

  await readExecutableNames(rows, 'linux')

  expect(rows.map((row) => row.name)).toEqual(rows.map((row) => `tool-${row.pid}`))
  expect(mostOpen).toBeLessThanOrEqual(3)
})

it('gives up on a wedged /proc after one second in total, not per read', async () => {
  // Each read takes 400 ms, so 1,000 rows would need minutes.
  readlink.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve('/bin/slow'), 400))
  )
  const rows = rowsOf(1_000)
  let done = false
  void readExecutableNames(rows, 'linux').then(() => (done = true))

  await vi.advanceTimersByTimeAsync(1_000)
  expect(done).toBe(true)
  const started = readlink.mock.calls.length
  const named = rows.filter((row) => row.name === 'slow').length
  expect(named).toBeGreaterThan(0)
  expect(named).toBeLessThan(10)

  await vi.advanceTimersByTimeAsync(5_000)
  expect(readlink).toHaveBeenCalledTimes(started)
  expect(rows.filter((row) => row.name !== undefined)).toHaveLength(named)
})
