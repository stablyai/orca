import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../worker-threads/worker-thread-diagnostics', () => ({
  readWorkerThreadMemoryData: async () => ({ workers: 0 })
}))

import {
  PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS,
  samplePreGoneSystemMemory
} from '../crash-reporting/memory/pre-gone-host-memory'
import { setActiveSink } from '../observability/tracer'
import {
  MAIN_MEMORY_HEARTBEAT_INTERVAL_MS,
  observeMainMemorySample,
  resetMainMemorySpikeCaptureForTest
} from './main-memory-spike-capture'

type SpanRecord = { name?: string; attributes?: Record<string, unknown> }
const records: SpanRecord[] = []
const flushAsync = vi.fn(async () => {})

beforeEach(() => {
  setActiveSink({
    push: (record: SpanRecord) => records.push(record),
    flush() {},
    flushAsync,
    close() {}
  })
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  resetMainMemorySpikeCaptureForTest()
  setActiveSink(null)
  records.length = 0
  flushAsync.mockClear()
  vi.useRealTimers()
  Reflect.deleteProperty(process, 'getProcessMemoryInfo')
})

it('catches a footprint spike that lasts about a minute on the host-memory tick', async () => {
  // A reported spike: 693 MB to 1,223 MB of footprint in 63 s, then back down to 908 MB. Starting
  // 5 s before a minute tick, a once-a-minute sampler sees only 735 MB and then 908 MB.
  const riseAt = 10 * 60_000 + 55_000
  const footprintMB = (ms: number): number => {
    if (ms < riseAt) {
      return 693
    }
    return ms <= riseAt + 63_000 ? Math.round(693 + ((ms - riseAt) / 63_000) * 530) : 908
  }
  Object.defineProperty(process, 'getProcessMemoryInfo', {
    value: async () => ({ private: footprintMB(Date.now()) * 1024, shared: 0 }),
    configurable: true
  })
  for (let ms = 0; ms <= 15 * 60_000; ms += PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS) {
    vi.setSystemTime(ms)
    await samplePreGoneSystemMemory(ms)
    await new Promise((resolve) => setImmediate(resolve))
  }
  await new Promise((resolve) => setImmediate(resolve))
  const spikes = records.filter((record) => record.name === 'memory.main-spike')
  expect(spikes).toHaveLength(1)
  expect(spikes[0].attributes).toMatchObject({
    trigger: 'short-window',
    baselineFootprintMB: 693,
    baseline_v8UsedHeapMB: expect.any(Number),
    baseline_v8Space_old_space_usedMB: expect.any(Number)
  })
  const heartbeats = records.filter((record) => record.name === 'memory.main-heartbeat')
  expect(heartbeats).toHaveLength(2)
  expect(heartbeats[0].attributes).toMatchObject({
    mainFootprintMB: 693,
    sessionMinFootprintMB: 693,
    heapUsedMB: expect.any(Number),
    v8UsedHeapMB: expect.any(Number)
  })
})

it('captures retained growth across an overnight gap once and does not re-fire on a plateau', async () => {
  const HOUR = 60 * 60_000
  const MINUTE = 60_000
  // Launch ramp (ignored)
  observeMainMemorySample(180, 0)
  // Quiet post-launch baseline before sleep
  observeMainMemorySample(411, 3 * MINUTE)
  // 8-hour overnight gap: short window is empty, so only the long-baseline trigger can catch it.
  const wakeMs = 3 * MINUTE + 8 * HOUR
  observeMainMemorySample(775, wakeMs)
  // Stays between 756 and 902 MiB for 104 samples (well past the 1 h cooldown)
  for (let i = 1; i <= 104; i += 1) {
    const mb = i % 2 === 0 ? 902 : 756
    observeMainMemorySample(mb, wakeMs + i * 2 * MINUTE)
  }
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))

  const spikes = records.filter((record) => record.name === 'memory.main-spike')
  expect(spikes).toHaveLength(1)
  expect(spikes[0].attributes).toMatchObject({
    trigger: 'retained-growth',
    mainFootprintMB: 775,
    baselineFootprintMB: 411,
    riseMB: 364,
    baselineAgeMs: 8 * HOUR,
    baseline_v8UsedHeapMB: expect.any(Number)
  })

  // Periodic heap-stats heartbeat fires at the low 10-minute cadence across the session.
  const heartbeats = records.filter((record) => record.name === 'memory.main-heartbeat')
  expect(heartbeats.length).toBeGreaterThanOrEqual(
    Math.floor((104 * 2 * MINUTE) / MAIN_MEMORY_HEARTBEAT_INTERVAL_MS)
  )
  expect(heartbeats.at(-1)?.attributes).toMatchObject({
    sessionMinFootprintMB: 411,
    rssMB: expect.any(Number),
    v8UsedHeapMB: expect.any(Number)
  })
  expect(flushAsync).toHaveBeenCalledTimes(1)
})

it('does not re-capture an unchanged plateau after a short-window spike or miss a later spike', async () => {
  const MINUTE = 60_000
  observeMainMemorySample(300, 0)
  observeMainMemorySample(400, 2 * MINUTE)
  // Short-window spike to 800 MiB
  observeMainMemorySample(800, 3 * MINUTE)
  // Unchanged plateau at 800 MiB after the 1-hour cooldown expires
  observeMainMemorySample(800, 63 * MINUTE)
  observeMainMemorySample(800, 69 * MINUTE)
  // Real spike to 1,200 MiB shortly after
  observeMainMemorySample(1200, 70 * MINUTE)
  observeMainMemorySample(800, 72 * MINUTE)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))

  const spikes = records.filter((record) => record.name === 'memory.main-spike')
  expect(spikes).toHaveLength(2)
  expect(spikes[0].attributes).toMatchObject({
    trigger: 'short-window',
    mainFootprintMB: 800,
    baselineFootprintMB: 400
  })
  expect(spikes[1].attributes).toMatchObject({
    trigger: 'short-window',
    mainFootprintMB: 1200,
    baselineFootprintMB: 800
  })
})

it('captures slow growth after a recovered spike once, without re-firing on later cycles', async () => {
  const MINUTE = 60_000
  let nowMs = 0
  let footprintMB = 600
  const moveTo = (targetMB: number, durationMs: number): void => {
    const startMB = footprintMB
    const steps = durationMs / PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS
    for (let step = 1; step <= steps; step += 1) {
      nowMs += PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS
      footprintMB = Math.round(startMB + ((targetMB - startMB) * step) / steps)
      observeMainMemorySample(footprintMB, nowMs)
    }
  }
  moveTo(600, 10 * MINUTE)
  moveTo(1600, MINUTE)
  moveTo(600, MINUTE)
  moveTo(600, 90 * MINUTE)
  // Two slow climbs, both well below the transient peak.
  for (let cycle = 0; cycle < 2; cycle += 1) {
    moveTo(1000, 5 * 60 * MINUTE)
    moveTo(600, 5 * 60 * MINUTE)
  }
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))

  const spikes = records.filter((record) => record.name === 'memory.main-spike')
  expect(
    spikes.map(({ attributes }) => [attributes?.trigger, attributes?.mainFootprintMB])
  ).toEqual([
    ['short-window', 933],
    ['retained-growth', 900]
  ])
})

it('coalesces heartbeat async drains while disk I/O is stalled', async () => {
  const MINUTE = 60_000
  const resolvers: (() => void)[] = []
  const stalledFlushAsync = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve)
      })
  )
  setActiveSink({
    push: (record: SpanRecord) => records.push(record),
    flush() {},
    flushAsync: stalledFlushAsync,
    close() {}
  })

  // Launch ramp + 24 hours of heartbeats while the first drain never settles
  observeMainMemorySample(400, 0)
  for (let m = 2; m <= 24 * 60; m += 10) {
    observeMainMemorySample(400, m * MINUTE)
  }
  expect(stalledFlushAsync).toHaveBeenCalledTimes(1)

  // Once disk I/O recovers, the next heartbeat drains normally
  resolvers.shift()?.()
  await new Promise((resolve) => setImmediate(resolve))
  observeMainMemorySample(400, 24 * 60 * MINUTE + 10 * MINUTE)
  expect(stalledFlushAsync).toHaveBeenCalledTimes(2)
})
