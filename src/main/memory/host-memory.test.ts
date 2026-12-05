import { expect, it, vi } from 'vitest'
import { collectHostMemory } from './host-memory'

const runProcess = vi.hoisted(() => vi.fn())

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('node:os', () => {
  const os = {
    platform: () => 'darwin',
    totalmem: () => 16 * 1024 ** 3,
    freemem: () => 256 * 1024 ** 2,
    cpus: () => [{}],
    loadavg: () => [0, 0, 0]
  }
  return { default: os, ...os }
})

const PROBE_OK = {
  code: 0,
  signal: null,
  timedOut: false,
  stdout: 'System-wide memory free percentage: 40%\n',
  stderr: ''
}

const PROBE_TIMED_OUT = {
  code: null,
  signal: 'SIGTERM',
  timedOut: true,
  stdout: '',
  stderr: ''
}

it('backs off after a probe times out, then reads memory_pressure again', async () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  runProcess
    .mockResolvedValue(PROBE_OK)
    .mockResolvedValueOnce(PROBE_TIMED_OUT)
    .mockResolvedValueOnce(PROBE_TIMED_OUT)

  expect((await collectHostMemory()).availableMemorySource).toBe('free-memory')
  now = 29_999
  expect((await collectHostMemory()).availableMemorySource).toBe('free-memory')
  expect(runProcess).toHaveBeenCalledTimes(1)

  now = 30_000
  await collectHostMemory()
  expect(runProcess).toHaveBeenCalledTimes(2)
  // Why: the second consecutive failure doubles the wait to 60 s.
  now = 89_999
  await collectHostMemory()
  expect(runProcess).toHaveBeenCalledTimes(2)

  now = 90_000
  const memory = await collectHostMemory()
  expect(memory.availableMemorySource).toBe('memory-pressure')
  expect(memory.availableMemory).toBe(Math.round(16 * 1024 ** 3 * 0.4))
  // Why: success resets the backoff, so the next snapshot probes immediately.
  await collectHostMemory()
  expect(runProcess).toHaveBeenCalledTimes(4)
})
