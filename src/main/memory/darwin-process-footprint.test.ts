import { basename } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'

const runProcess = vi.hoisted(() => vi.fn())
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock(import('node:fs/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  access: () => Promise.resolve()
}))

const START = 1_000_000
const HELPER = new Map([[42, 1_000]])
const TOP = new Map([[42, 2 * 1024 ** 2]])
const failing = new Set<string>()

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  failing.clear()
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

function at(offsetMs: number): number {
  vi.setSystemTime(START + offsetMs)
  return Date.now()
}

async function loadReader(): Promise<(now: number) => Promise<ReadonlyMap<number, number> | null>> {
  return (await import('./darwin-process-footprint')).readDarwinProcessFootprints
}

it('retries failed footprint sources after a cooldown instead of disabling them for the session', async () => {
  const read = await loadReader()
  failing.add('orca-process-footprint').add('top')
  expect(await read(at(0))).toBeNull()
  expect(await read(at(59_999))).toBeNull()
  expect(runProcess).toHaveBeenCalledTimes(2)

  failing.delete('top')
  expect(await read(at(60_000))).toEqual(TOP)
  expect(runProcess).toHaveBeenCalledTimes(4)

  failing.clear()
  expect(await read(at(120_000))).toEqual(HELPER)
})

it('stops serving a footprint sample older than 10 s once sampling fails', async () => {
  const read = await loadReader()
  expect(await read(at(0))).toEqual(HELPER)

  failing.add('orca-process-footprint').add('top')
  expect(await read(at(10_000))).toEqual(HELPER)
  expect(await read(at(10_001))).toBeNull()
})
