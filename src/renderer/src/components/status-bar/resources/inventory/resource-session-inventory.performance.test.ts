import { afterEach, expect, it, vi } from 'vitest'
import {
  ptySessionIdentity,
  type PtyListedSession
} from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { ResourceSessionInventoryCache } from './resource-session-inventory-cache'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const session = (id: string): PtyListedSession => ({
  id,
  incarnationId: 'active',
  cwd: '',
  title: 'shell',
  agentOwnership: 'absent'
})

it.each([300, 3000])('an unrelated spawn visits none of %i old identities', async (size) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const rows = Array.from({ length: size }, (_, index) => session(`pty-${index}`))
  const listings = [
    rows,
    [...rows.slice(0, 1), session('unrelated'), ...rows.slice(1)],
    [session('unrelated'), ...rows.slice(1)]
  ]
  const cache = new ResourceSessionInventoryCache(async () => listings.shift() ?? [], true)
  const removed: string[] = []
  cache.subscribeRemoval(
    (identity) => removed.push(identity),
    () => true
  )
  cache.setActive(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(cache.getSnapshot().sessionInventory.sessions).toHaveLength(size)

  // Count iterations of any map holding exactly the old identities, the layer that owns the scan.
  const iterations = [
    vi.spyOn(Map.prototype, 'keys'),
    vi.spyOn(Map.prototype, 'values'),
    vi.spyOn(Map.prototype, 'entries'),
    vi.spyOn(Map.prototype, 'forEach'),
    vi.spyOn(Map.prototype, Symbol.iterator)
  ]
  await vi.advanceTimersByTimeAsync(100)
  await cache.refresh()
  const oldIdentityScans = iterations
    .flatMap((spy) => spy.mock.contexts)
    .filter((map) => map instanceof Map && map.size === size).length
  for (const spy of iterations) {
    spy.mockRestore()
  }
  expect(cache.getSnapshot().sessionInventory.sessions).toHaveLength(size + 1)
  expect(oldIdentityScans).toBe(0)

  await vi.advanceTimersByTimeAsync(100)
  await cache.refresh()
  expect(removed).toEqual([ptySessionIdentity(session('pty-0'))])
  cache.dispose()
})
