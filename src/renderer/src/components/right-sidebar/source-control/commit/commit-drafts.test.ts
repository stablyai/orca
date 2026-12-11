import { describe, expect, it } from 'vitest'
import { normalizeSourceControlViewMode } from './commit-drafts'

describe('normalizeSourceControlViewMode', () => {
  it('passes through persisted tree and list modes', () => {
    expect(normalizeSourceControlViewMode('tree')).toBe('tree')
    expect(normalizeSourceControlViewMode('list')).toBe('list')
  })

  it('falls back to tree when nothing valid is persisted', () => {
    expect(normalizeSourceControlViewMode(undefined)).toBe('tree')
    expect(normalizeSourceControlViewMode('grid')).toBe('tree')
  })
})
