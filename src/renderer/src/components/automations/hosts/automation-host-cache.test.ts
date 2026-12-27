import { describe, expect, it } from 'vitest'
import type { StableAutomationCatalogRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { createAutomationHostCache } from './automation-host-cache'

const SELF: StableAutomationCatalogRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'self' }
}

describe('automation host cache invalidation', () => {
  it('stays stale after invalidation until a refetch commits, even if that refetch is fenced off', () => {
    const cache = createAutomationHostCache({
      now: () => 1_000,
      catalogGeneration: () => 0,
      connectionGeneration: () => 0
    })
    cache.commit(cache.beginRequest(SELF), { rows: [] })
    expect(cache.freshness(SELF)).toBe('fresh')

    const key = cache.keys()[0]!
    cache.invalidateKey(key)
    const fenced = cache.beginRequest(SELF)
    // A membership change fences the in-flight refetch; its answer must not commit.
    cache.abandonRequest(fenced)
    expect(cache.commit(fenced, { rows: [] })).toBe(false)
    expect(cache.freshness(SELF)).toBe('stale')

    cache.commit(cache.beginRequest(SELF), { rows: [] })
    expect(cache.freshness(SELF)).toBe('fresh')
  })
})
