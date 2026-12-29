import { describe, expect, it } from 'vitest'
import { joinCompatibleWorktreeForget, worktreeForgetOptionsKey } from './worktree-forget-in-flight'

describe('worktree forget coalescing', () => {
  it('does not let a strict caller join a best-effort forget', () => {
    const promise = Promise.resolve({})
    const inFlight = {
      optionsKey: worktreeForgetOptionsKey(false),
      promise
    }

    expect(worktreeForgetOptionsKey(true)).not.toBe(inFlight.optionsKey)
    expect(() =>
      joinCompatibleWorktreeForget(inFlight, worktreeForgetOptionsKey(true), 'repo::/wt')
    ).toThrow('Worktree deletion already in progress: repo::/wt')
  })

  it('lets equal forget policies join the same promise', () => {
    const promise = Promise.resolve({})
    const inFlight = { optionsKey: worktreeForgetOptionsKey(true), promise }

    expect(
      joinCompatibleWorktreeForget(inFlight, worktreeForgetOptionsKey(true), 'repo::/wt')
    ).toBe(promise)
  })
})
