import { afterEach, expect, it, vi } from 'vitest'
import { createPushServerHarness } from './http/push-server-harness.test-fixture.js'
import { startPushBackground } from './push-background.js'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function fixture(mode: 'active' | 'validation' = 'active') {
  const harness = await createPushServerHarness()
  const runtime = harness.server
  const challenges = vi.spyOn(runtime.challenges, 'pruneExpired').mockResolvedValue(0)
  const sessions = vi.spyOn(runtime.sessions, 'pruneExpired').mockResolvedValue(0)
  const deliveries = vi
    .spyOn(runtime.deliveryStore, 'prune')
    .mockResolvedValue({ deleted: 0, saturated: false })
  const repairs = vi
    .spyOn(runtime.deliveryStore, 'repairHeads')
    .mockResolvedValue({ deleted: 0, saturated: false })
  vi.spyOn(runtime.worker, 'start').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
  const stop = startPushBackground({ mode }, runtime)
  cleanups.push(async () => {
    await stop()
    await harness.close()
  })
  return { stop, challenges, sessions, deliveries, repairs, warn }
}

it('repairs queue heads every second, since claims cannot see an unmarked row', async () => {
  const h = await fixture()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(h.repairs).toHaveBeenCalledTimes(5)
  await h.stop()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(h.repairs).toHaveBeenCalledTimes(5)
})

it('keeps validation mode free of sweeps and timers', async () => {
  const h = await fixture('validation')
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(h.challenges).not.toHaveBeenCalled()
  expect(h.sessions).not.toHaveBeenCalled()
  expect(h.deliveries).not.toHaveBeenCalled()
  expect(h.repairs).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
