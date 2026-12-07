import { describe, expect, it } from 'vitest'
import { branchName } from './branch-name'

describe('branchName', () => {
  it('drops a symbolic HEAD that is not a local branch', () => {
    expect(branchName('refs/custom/head')).toBe('')
    expect(branchName('refs/tags/v1')).toBe('')
  })

  it('keeps a local branch short name and an already-short name', () => {
    expect(branchName('refs/heads/refs/custom/head')).toBe('refs/custom/head')
    expect(branchName('refs/heads/main')).toBe('main')
    expect(branchName('feature')).toBe('feature')
    expect(branchName('')).toBe('')
  })
})
