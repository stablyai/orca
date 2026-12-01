import { afterEach, describe, expect, it, vi } from 'vitest'

const top = vi.hoisted(() => ({ runs: 0 }))

vi.mock('node:fs/promises', () => ({
  // No bundled helper: the `top` source, which reuses a sample for 10 s.
  access: () => Promise.reject(new Error('missing')),
  constants: { X_OK: 1 }
}))
vi.mock('@orca/process-host', () => ({
  runProcess: async () => {
    top.runs += 1
    return { code: 0, timedOut: false, stdout: `PID MEM\n10 ${top.runs}M\n` }
  }
}))

const { readDarwinProcessFootprints } = await import('./darwin-process-footprint')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('readDarwinProcessFootprints cache (C1-01)', () => {
  it('reuses a sample by elapsed time, whatever the wall clock does, and keeps its own wall time', async () => {
    let mono = 5_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => mono)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 10, 30, 12))
    const first = await readDarwinProcessFootprints()
    expect(first?.sampledAt).toBe(Date.UTC(2026, 10, 30, 12))
    // The wall clock jumps an hour ahead; 2 s really passed: still the same sample.
    vi.setSystemTime(Date.UTC(2026, 10, 30, 13))
    mono += 2_000
    expect(await readDarwinProcessFootprints()).toBe(first)
    // The wall clock goes back; 11 s really passed: a fresh sample.
    vi.setSystemTime(Date.UTC(2026, 10, 30, 11))
    mono += 9_000
    const second = await readDarwinProcessFootprints()
    expect(second).not.toBe(first)
    expect(top.runs).toBe(2)
  })
})
