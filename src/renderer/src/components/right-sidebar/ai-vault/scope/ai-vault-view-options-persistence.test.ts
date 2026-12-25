import { describe, expect, it } from 'vitest'
import { normalizeAiVaultViewOptions } from './ai-vault-view-options-persistence'

describe('normalizeAiVaultViewOptions', () => {
  it('keeps saved sorts, and gives saves without a valid direction their sort’s own', () => {
    const read = (saved: Record<string, unknown>) => {
      const { sort, sortDirection } = normalizeAiVaultViewOptions(saved)
      return [sort, sortDirection]
    }
    // Saves from before directions existed.
    expect(read({ sort: 'created' })).toEqual(['created', 'desc'])
    expect(read({})).toEqual(['updated', 'desc'])
    expect(read({ sort: 'name' })).toEqual(['name', 'asc'])
    expect(read({ sort: 'name', sortDirection: 'desc' })).toEqual(['name', 'desc'])
    expect(read({ sort: 'updated', sortDirection: 'asc' })).toEqual(['updated', 'asc'])
    expect(read({ sort: 'name', sortDirection: 'up' })).toEqual(['name', 'asc'])
    // A sort this build doesn't know falls back whole, so its direction can't apply to Last updated.
    expect(read({ sort: 'model', sortDirection: 'asc' })).toEqual(['updated', 'desc'])
  })
})
