import { afterEach, expect, it, vi } from 'vitest'
import {
  cleanupDurablePushFixtures,
  fixture,
  notification
} from './durable-push-store.test-fixture.js'
import { DurablePushWorker, SAVE_WINDOW_MS } from './durable-push-worker.js'
import type { PushDispatcher } from './push-dispatcher.js'

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await cleanupDurablePushFixtures()
})

async function workerFixture() {
  const f = await fixture()
  const sendOnce = vi.fn(async () => ({ status: 'sent' as const, recipient: 'recipient-hash' }))
  const worker = new DurablePushWorker(f.store, { sendOnce } as unknown as PushDispatcher, {
    now: f.clock
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await f.store.accept('host', 'phone', notification(1))
  return { ...f, worker, sendOnce }
}

it('saves a sent delivery again when the first write fails, instead of sending it twice', async () => {
  const { store, worker, sendOnce, advance } = await workerFixture()
  const finish = vi.spyOn(store, 'finish').mockRejectedValueOnce(new Error('database_restarting'))
  await worker.runDue()
  advance(60_000)
  await worker.runDue()
  expect(sendOnce).toHaveBeenCalledOnce()
  expect(finish).toHaveBeenCalledTimes(2)
  expect(finish.mock.calls[1]).toEqual(finish.mock.calls[0])
  expect(await store.pendingCount('phone')).toBe(0)
  await worker.stop()
})

it('stops saving once a fault has lasted the whole window', async () => {
  const { store, worker } = await workerFixture()
  const finish = vi.spyOn(store, 'finish').mockRejectedValue(new Error('lasting_fault'))
  vi.useFakeTimers()
  const run = worker.runDue().catch((error: Error) => error.message)
  await vi.waitFor(() => expect(finish).toHaveBeenCalled())
  await vi.advanceTimersByTimeAsync(SAVE_WINDOW_MS / 2)
  const halfway = finish.mock.calls.length
  expect(halfway).toBeGreaterThan(15)
  await vi.advanceTimersByTimeAsync(SAVE_WINDOW_MS / 2 + 2_000)
  expect(await run).toBe('lasting_fault')
  const attempts = finish.mock.calls.length
  expect(attempts).toBeGreaterThan(halfway)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(finish).toHaveBeenCalledTimes(attempts)
  await worker.stop()
})
