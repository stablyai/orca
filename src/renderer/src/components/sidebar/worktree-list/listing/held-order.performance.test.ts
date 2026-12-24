import { expect, it, vi } from 'vitest'
import { mergeHeldOrder } from './held-order'

// #78490 enabled a growing predecessor scan per arrival while Projects was hovered.
it('places incoming runs after their held anchors without searching the growing result', () => {
  const arrivals = Array.from({ length: 200 }, (_, i) => `ssh/${i}`)
  const held = ['local/a', 'removed', 'local/b']
  const next = ['first', 'local/b', ...arrivals, 'local/a', 'last']
  const searches = vi.spyOn(Array.prototype, 'indexOf')
  try {
    const merged = mergeHeldOrder(held, next)
    const scans = searches.mock.calls.length
    expect(merged).toEqual(['first', 'local/a', 'last', 'local/b', ...arrivals])
    expect(scans).toBe(0)
  } finally {
    searches.mockRestore()
  }
})
