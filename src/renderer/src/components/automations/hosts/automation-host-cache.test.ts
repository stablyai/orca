import { describe, expect, it } from 'vitest'
import type { StableAutomationCatalogRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { createAutomationHostCache } from './automation-host-cache'

const SELF: StableAutomationCatalogRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'self' }
}

const ORPHAN: StableAutomationCatalogRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'orphan' }
}

describe('automation host cache orphan count', () => {
  it('keeps the newest count after the orphan entry is evicted, so it does not come back', () => {
    const cache = createAutomationHostCache({
      catalogGeneration: () => 0,
      connectionGeneration: () => 0
    })
    cache.commit(cache.beginRequest(SELF), { rows: [], orphanCount: 1 })
    cache.commit(cache.beginRequest(ORPHAN), { rows: [], orphanCount: 0 })
    cache.evict(cache.keys()[1]!)
    expect(cache.get(SELF)?.orphanCount).toBe(0)
  })
})

describe('automation host cache invalidation', () => {
  it('asks again when a membership change fences a request still in flight', () => {
    let generation = 0
    const cache = createAutomationHostCache({
      catalogGeneration: () => generation,
      connectionGeneration: () => 0
    })
    cache.trackRequest(cache.beginRequest(SELF), Promise.resolve())
    expect(cache.pendingRequest(SELF)).not.toBeNull()
    generation += 1
    expect(cache.pendingRequest(SELF)).toBeNull()
  })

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
