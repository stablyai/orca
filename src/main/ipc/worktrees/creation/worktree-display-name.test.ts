import { describe, expect, it } from 'vitest'
import { sanitizeWorktreeDisplayName } from './worktree-display-name'

describe('sanitizeWorktreeDisplayName caps at 120 code units without splitting emoji', () => {
  it('keeps a trailing emoji whole when the sanitized name hits the cap', () => {
    const name = 'a'.repeat(119) + '😀tail'
    const sanitized = sanitizeWorktreeDisplayName(name)
    expect(sanitized).toBeDefined()
    expect(sanitized?.isWellFormed()).toBe(true)
  })

  it('keeps a short name unchanged', () => {
    expect(sanitizeWorktreeDisplayName('feat/orca-emoji')).toBe('feat/orca-emoji')
  })

  it('still returns undefined for blank input', () => {
    expect(sanitizeWorktreeDisplayName('   ')).toBeUndefined()
  })
})
