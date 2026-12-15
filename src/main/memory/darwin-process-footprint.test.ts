import { basename } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'

const runProcess = vi.hoisted(() => vi.fn())
const access = vi.hoisted(() => vi.fn())
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock(import('node:fs/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  access
}))

const WALL_CLOCK_START = 1_000_000_000
const HELPER = new Map([[42, 1_000]])
const TOP = new Map([[42, 2 * 1024 ** 2]])
const failing = new Set<string>()
let monotonicMs = 0

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'], now: WALL_CLOCK_START })
  failing.clear()
  access.mockReset()
  access.mockResolvedValue(undefined)
  runProcess.mockReset()
  runProcess.mockImplementation(async (spec: ProcessSpec) => {
    const name = basename(spec.program)
    const ok = { code: 0, signal: null, timedOut: false, stderr: '' }
    if (failing.has(name)) {
      return { ...ok, code: null, signal: 'SIGTERM', timedOut: true, stdout: '' }
    }
    return { ...ok, stdout: name === 'top' ? 'PID MEM\n42 2M\n' : '42 1000\n' }
  })
})

afterEach(() => {
  vi.useRealTimers()
})

async function loadReader(): Promise<
  (atMs: number) => Promise<ReadonlyMap<number, number> | null>
> {
  const { readDarwinProcessFootprints } = await import('./darwin-process-footprint')
  return (atMs) => {
    monotonicMs = atMs
    return readDarwinProcessFootprints(() => monotonicMs)
  }
}

function probeError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

it('retries failed footprint sources after a cooldown instead of disabling them for the session', async () => {
  const read = await loadReader()
  failing.add('orca-process-footprint').add('top')
  expect(await read(0)).toBeNull()
  expect(await read(59_999)).toBeNull()
  expect(runProcess).toHaveBeenCalledTimes(2)

  failing.delete('top')
  expect(await read(60_000)).toEqual(TOP)
  expect(runProcess).toHaveBeenCalledTimes(4)

  failing.clear()
  expect(await read(120_000)).toEqual(HELPER)
})

it('ages samples and retry cooldowns by monotonic time when the wall clock moves backward', async () => {
  const read = await loadReader()
  expect(await read(0)).toEqual(HELPER)

  vi.setSystemTime(WALL_CLOCK_START - 3_600_000)
  failing.add('orca-process-footprint').add('top')
  expect(await read(10_000)).toEqual(HELPER)
  expect(await read(10_001)).toBeNull()

  failing.clear()
  expect(await read(69_999)).toBeNull()
  expect(await read(70_000)).toEqual(HELPER)
})

it('caches a missing helper but re-probes after a transient probe error', async () => {
  const read = await loadReader()
  access.mockRejectedValue(probeError('ENOENT'))
  expect(await read(0)).toEqual(TOP)
  expect(await read(60_000)).toEqual(TOP)
  expect(access).toHaveBeenCalledTimes(1)

  vi.resetModules()
  const reprobe = await loadReader()
  access.mockReset()
  access.mockRejectedValueOnce(probeError('EIO')).mockResolvedValue(undefined)
  expect(await reprobe(0)).toEqual(TOP)
  expect(await reprobe(59_999)).toEqual(TOP)
  expect(access).toHaveBeenCalledTimes(1)
  expect(await reprobe(60_000)).toEqual(HELPER)
  expect(access).toHaveBeenCalledTimes(2)
})
