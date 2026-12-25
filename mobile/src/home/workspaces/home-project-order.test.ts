import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
import { homeManualRepoOrderRankById } from './home-project-order'

describe('homeManualRepoOrderRankById', () => {
  it("ranks each computer's served repos under this list's scoped repo keys", () => {
    const ranks = homeManualRepoOrderRankById([{ id: 'mac' }, { id: 'box' }], {
      mac: { repos: [{ id: 'r3' }, { id: 'r1' }] },
      box: { repos: [{ id: 'r1' }, { id: 'r2' }] }
    })
    expect(ranks).toBeDefined()
    expect(ranks?.get('["mac","r3"]')).toBe(0)
    expect(ranks?.get('["mac","r1"]')).toBe(1)
    expect(ranks?.get('["box","r1"]')).toBe(0)
    expect(ranks?.get('["box","r2"]')).toBe(1)
  })

  it('gives no rank when no desktop answers with a catalog', () => {
    expect(homeManualRepoOrderRankById([{ id: 'mac' }], { mac: null })).toBeUndefined()
    expect(homeManualRepoOrderRankById([], {})).toBeUndefined()
  })
})
