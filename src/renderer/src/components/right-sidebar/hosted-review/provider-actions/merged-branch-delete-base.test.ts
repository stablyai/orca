import { describe, expect, it } from 'vitest'
import { mergedBranchDeleteBase } from './merged-branch-delete-base'

describe('mergedBranchDeleteBase', () => {
  it('uses the GitLab merge request target when there is no GitHub PR', () => {
    expect(mergedBranchDeleteBase({ baseRefName: 'release' }, null)).toBe('release')
  })

  it('falls back to the GitHub PR base', () => {
    expect(mergedBranchDeleteBase({}, { baseRefName: 'main' })).toBe('main')
  })

  it('is undefined when neither source knows the target', () => {
    expect(mergedBranchDeleteBase({ baseRefName: ' ' }, undefined)).toBeUndefined()
  })
})
