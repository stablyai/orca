import { expect, it } from 'vitest'
import { MEDIA_HANDLE_TTL_MS, MediaHandleRegistry } from './media-handle-registry'

it('does not count time away as idle, but keeps the idle time from before it', () => {
  let now = 0
  const registry = new MediaHandleRegistry({ now: () => now, discard: () => {} })
  const [idle] = registry.mint([{ uri: 'file://idle', mime: 'image/png', byteLength: 4 }])
  now = MEDIA_HANDLE_TTL_MS - 1000
  const [active] = registry.mint([{ uri: 'file://active', mime: 'image/png', byteLength: 4 }])
  registry.setAway(true)
  now += 10 * MEDIA_HANDLE_TTL_MS
  const [whileAway] = registry.mint([{ uri: 'file://away', mime: 'image/png', byteLength: 4 }])
  registry.setAway(false)
  expect(registry.liveCount()).toBe(3)
  now += 1000
  expect(registry.liveCount()).toBe(2)
  expect(() => registry.name(idle!.handle)).toThrow()
  expect(registry.name(active!.handle)).toBeNull()
  // Minted while away: it gets a full idle window from the resume, not the time away on top.
  now += MEDIA_HANDLE_TTL_MS
  expect(() => registry.name(whileAway!.handle)).toThrow()
})
