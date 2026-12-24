import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createPdfPageOpenAuthority } from './pdf-page-open-authority'

function renderer(id: number) {
  return Object.assign(new EventEmitter(), { id })
}

it('scopes cancellation and one-time claims to sender, turn and bound owner', () => {
  const authority = createPdfPageOpenAuthority()
  const sender = renderer(1)
  const otherSender = renderer(2)
  const owner = renderer(3)
  const otherOwner = renderer(4)
  const stale = authority.begin(sender, 1)
  const current = authority.begin(sender, 2)
  const independent = authority.begin(otherSender, 1)
  if (!stale || !current || !independent) {
    throw new Error('Expected handles')
  }
  expect(authority.bind(stale, owner)).toBe(false)
  expect(authority.begin(sender, 1)).toBeNull()
  expect(authority.bind(current, owner)).toBe(true)
  expect(authority.bind(independent, otherOwner)).toBe(true)
  authority.cancel(sender, 1)
  authority.cancel(renderer(5), 2)
  expect(authority.claim(otherOwner, current)).toBe(false)
  expect(authority.claim(owner, current)).toBe(true)
  expect(authority.claim(owner, current)).toBe(false)
  authority.unclaim(otherOwner, current)
  expect(authority.claim(owner, current)).toBe(false)
  authority.unclaim(owner, current)
  expect(authority.claim(owner, current)).toBe(true)
  authority.finish(owner, current)
  expect(authority.claim(owner, current)).toBe(false)
  expect(authority.claim(otherOwner, independent)).toBe(true)
  authority.reset()
})

it('rejects cancelled, expired and renderer-disposed requests before delivery or claim', () => {
  vi.useFakeTimers()
  try {
    const authority = createPdfPageOpenAuthority()
    const sender = renderer(1)
    const owner = renderer(2)
    authority.cancel(sender, 1)
    expect(authority.begin(sender, 1)).toBeNull()
    const buffered = authority.begin(sender, 2)
    if (!buffered) {
      throw new Error('Expected handle')
    }
    authority.cancel(sender, 2)
    expect(authority.bind(buffered, owner)).toBe(false)
    const live = authority.begin(sender, 3)
    if (!live) {
      throw new Error('Expected handle')
    }
    expect(authority.bind(live, owner)).toBe(true)
    owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(authority.active(live)).toBe(true)
    owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(authority.claim(owner, live)).toBe(false)
    const expired = authority.begin(sender, 4)
    if (!expired) {
      throw new Error('Expected handle')
    }
    const notifications: string[] = []
    expect(authority.bind(expired, owner, (handle) => notifications.push(handle))).toBe(true)
    vi.advanceTimersByTime(30_000)
    expect(notifications).toEqual([expired])
    expect(authority.bind(expired, owner)).toBe(false)
    expect(authority.begin(sender, 4)).toBeNull()
    const gone = authority.begin(sender, 5)
    if (!gone) {
      throw new Error('Expected handle')
    }
    sender.emit('destroyed')
    expect(authority.bind(gone, owner)).toBe(false)
    const reloaded = renderer(3)
    const previous = authority.begin(reloaded, 1)
    if (!previous) {
      throw new Error('Expected handle')
    }
    reloaded.emit('did-navigate')
    expect(authority.active(previous)).toBe(false)
    const afterReload = authority.begin(reloaded, 1)
    expect(afterReload).not.toBeNull()
    authority.reset()
  } finally {
    vi.useRealTimers()
  }
})
