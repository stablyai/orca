import { describe, expect, it } from 'vitest'
import {
  formatPreservedBranchMeta,
  splitBranchNameForMiddleTruncation
} from './PreservedBranchBatchReviewDialog'

describe('splitBranchNameForMiddleTruncation', () => {
  it('keeps short branch names intact without splitting', () => {
    expect(splitBranchNameForMiddleTruncation('fix/tabs')).toEqual({
      start: 'fix/tabs',
      end: ''
    })
  })

  it('preserves the trailing 8-character distinguishing suffix on long branch names', () => {
    const branch = 'detached-agent-a11834fc8161cd0f1-821508b'
    const parts = splitBranchNameForMiddleTruncation(branch)
    expect(parts).toEqual({
      start: 'detached-agent-a11834fc8161cd0f1',
      end: '-821508b'
    })
    expect(`${parts.start}${parts.end}`).toBe(branch)
  })
})

describe('formatPreservedBranchMeta', () => {
  it('omits the short SHA when the branch name already ends with it', () => {
    expect(
      formatPreservedBranchMeta('orca', 'detached-agent-a11834fc8161cd0f1-821508b', '821508bc91a2')
    ).toBe('orca')
  })

  it('includes the 7-char SHA when distinct from the branch name suffix', () => {
    expect(formatPreservedBranchMeta('api-gateway', 'feat/quick-filter', '9c4e120af011')).toBe(
      'api-gateway · 9c4e120'
    )
  })

  it('returns only the repo label when expectedHead is absent', () => {
    expect(formatPreservedBranchMeta('docs', 'feat/missing-head')).toBe('docs')
  })
})
