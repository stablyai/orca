import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'

const IDS = ['env-a', 'env-b', 'env-c']
const SERVERS: PublicKnownRuntimeEnvironment[] = IDS.map((id, index) => ({
  id,
  name: id,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [
    { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: `ws://192.0.2.${70 + index}:6768` }
  ],
  preferredEndpointId: 'ws'
}))
/** status.get answers, released by the test. */
const answers: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  answers.length = 0
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    api: {
      runtimeEnvironments: {
        list: async () => SERVERS,
        getStatus: ({ selector }: { selector: string }) =>
          new Promise((resolve) => {
            const { result } = createCompatibleRuntimeStatusResponse(`${selector}-runtime`)
            answers.push(() => resolve({ id: 'status', ok: true, result }))
          })
      },
      updater: { getVersion: async () => '1.3.0' }
    }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// Follow-up to #51159 review C3: each server's result copied the whole update map in its own
// store write, so a refresh of N servers copied N² entries. Results now share a 100 ms window.
it.each([
  { name: 'all within one window', gapAfterFirstMs: 50, resultWrites: 1 },
  { name: 'the first alone past the window', gapAfterFirstMs: 150, resultWrites: 2 }
])('publishes a refresh in few store writes: $name', async ({ gapAfterFirstMs, resultWrites }) => {
  const store = createTestStore()
  let writes = 0
  store.subscribe((state, previous) => {
    if (state.remoteServerUpdates !== previous.remoteServerUpdates) {
      writes += 1
    }
  })
  const refresh = store.getState().refreshRemoteServerUpdates()
  await vi.advanceTimersByTimeAsync(0)
  expect(answers).toHaveLength(IDS.length)
  expect(writes).toBe(1)

  answers[0]()
  await vi.advanceTimersByTimeAsync(gapAfterFirstMs)
  answers[1]()
  answers[2]()
  await vi.advanceTimersByTimeAsync(0)
  await refresh

  // One write lists the servers; the rest publish results, the last one flushed on completion.
  expect(writes).toBe(1 + resultWrites)
  expect(vi.getTimerCount()).toBe(0)
  for (const id of IDS) {
    expect(store.getState().remoteServerUpdates.get(id)?.runtimeId).toBe(`${id}-runtime`)
  }
})
