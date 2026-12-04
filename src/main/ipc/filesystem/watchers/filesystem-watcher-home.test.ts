import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalWatcher } from './filesystem-watcher-local-events'

const { subscribe } = vi.hoisted(() => ({ subscribe: vi.fn() }))
vi.mock('@parcel/watcher', () => ({ subscribe }))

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
      expect(subscribe.mock.calls[0]?.[2]).toMatchObject({
        ignore: ['.local/share/Trash', '.local/share/containers', '.local/share/Steam', '.var/app']
      })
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
