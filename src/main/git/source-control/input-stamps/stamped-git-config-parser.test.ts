import { describe, expect, it } from 'vitest'
import { isGitConfigFalse, isGitConfigTrue } from './stamped-git-config-parser'

describe('Git boolean config parsing', () => {
  it.each(['true', 'yes', 'on', '1', '1k', '0x1', '-1'])('reads %s as true', (value) => {
    expect(isGitConfigTrue(value)).toBe(true)
    expect(isGitConfigFalse(value)).toBe(false)
  })

  it.each(['false', 'no', 'off', '0', '0x0', '0k'])('reads %s as false', (value) => {
    expect(isGitConfigTrue(value)).toBe(false)
    expect(isGitConfigFalse(value)).toBe(true)
  })

  it('treats a missing or invalid value as neither', () => {
    expect(isGitConfigTrue(undefined)).toBe(false)
    expect(isGitConfigFalse(undefined)).toBe(false)
    expect(isGitConfigTrue('maybe')).toBe(false)
    expect(isGitConfigFalse('maybe')).toBe(false)
  })
})
