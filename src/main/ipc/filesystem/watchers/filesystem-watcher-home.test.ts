import { homedir } from 'node:os'
import { ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalWatcher } from './filesystem-watcher-local-events'
import { subscribeThroughWatcherSupervisor } from '../watcher-process/supervision/parcel-watcher-supervisor-subscribe'
import { takePendingSubscribe } from '../watcher-process/supervision/parcel-watcher-pending-subscribe'
import type { WatcherProcessSubscriptionRecord } from '../watcher-process/parcel-watcher-process-subscription'
import { startWatcherDeliveryCanary } from '../watcher-process/event-delivery/parcel-watcher-delivery-canary'

const { subscribe } = vi.hoisted(() => ({ subscribe: vi.fn() }))
vi.mock('@parcel/watcher', () => ({ subscribe }))

it('does not arm a Parcel canary when the crawl child starts with idle probes disabled', async () => {
  vi.stubEnv('ORCA_WATCHER_CANARY_DIR', '')
  vi.useFakeTimers()
  subscribe.mockReset().mockResolvedValue({ unsubscribe: async () => {} })
  try {
    void startWatcherDeliveryCanary(() => ({
      revision: 1,
      liveSubscriptions: 1,
      pendingCrawlStartedAt: null,
      lastNativeCallbackAt: 0
    }))
    await vi.advanceTimersByTimeAsync(0)
    expect(subscribe).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  }
})

it.runIf(process.platform === 'linux')(
  'bounds the home crawl and releases a late subscription',
  async () => {
    const home = resolve(homedir())
    const started = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<{ unsubscribe: () => Promise<void> }>()
    const released = Promise.withResolvers<void>()
    subscribe.mockImplementation(() => {
      started.resolve()
      return pending.promise
    })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const settled = createLocalWatcher(home, home).then(
      (root) => root,
      (error: unknown) => error
    )
    let result: unknown
    void settled.then((value) => (result = value))
    try {
      await started.promise
      await vi.advanceTimersByTimeAsync(60_000)
      expect(result).toMatchObject({ code: 'subscribe_timeout' })
    } finally {
      pending.resolve({ unsubscribe: async () => released.resolve() })
      const outcome = await settled
      if (outcome && typeof outcome === 'object' && 'subscription' in outcome) {
        // The baseline installs the late native watcher, which the test must also release.
        await pending.promise.then((watcher) => watcher.unsubscribe())
      }
      vi.useRealTimers()
    }
    await released.promise
  }
)

it('bounds a dedicated home subscription even when the child never acknowledges starting', async () => {
  vi.useFakeTimers()
  const child = new ChildProcess()
  const records = new Map<number, WatcherProcessSubscriptionRecord>()
  try {
    const pending = subscribeThroughWatcherSupervisor({
      dir: resolve(homedir()),
      callback: () => {},
      opts: {},
      hooks: { subscribeTimeoutMs: 60_000, boundSubscribeBeforeStart: true },
      shutdownRequested: false,
      entryPath: process.execPath,
      useInProcessVitestFallback: false,
      allocateId: () => 1,
      records,
      pendingUnsubscribes: new Map(),
      ensureWatcherProcess: () => child,
      getChild: () => child,
      getTerminationPromise: () => null,
      killWatcherChildIfIdle: async () => {},
      terminateUnavailableChild: async () => {},
      sendSubscribe: () => {},
      sendToChild: () => {},
      cancelPendingSubscribe: (record, error) => {
        records.delete(record.id)
        takePendingSubscribe(record)?.reject(error)
      }
    })
    let failure: unknown
    void pending.catch((error: unknown) => (failure = error))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failure).toMatchObject({ code: 'subscribe_timeout' })
    expect(records.size).toBe(0)
  } finally {
    for (const record of records.values()) {
      takePendingSubscribe(record)?.reject(new Error('Test ended before subscription settled'))
    }
    vi.useRealTimers()
  }
})
