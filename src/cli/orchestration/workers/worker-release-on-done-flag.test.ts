import { describe, expect, it } from 'vitest'
import { keepsOpenAfterStart } from './worker-launch-handler'

describe('worker-start --release-on-done in the CLI', () => {
  it('never keeps a new-worktree worker open, whatever the host default says', () => {
    const flags = new Map<string, string | boolean>([
      ['worktree', 'new-top-level'],
      ['release-on-done', true]
    ])
    expect(keepsOpenAfterStart(flags, true)).toBe(false)
    expect(keepsOpenAfterStart(flags, undefined)).toBe(false)
  })

  it('keeps the new-worktree default without it', () => {
    const flags = new Map<string, string | boolean>([['worktree', 'new-top-level']])
    expect(keepsOpenAfterStart(flags, true)).toBe(true)
    expect(keepsOpenAfterStart(flags, undefined)).toBe(true)
    expect(keepsOpenAfterStart(new Map([['keep-open', true]]), false)).toBe(true)
  })
})
