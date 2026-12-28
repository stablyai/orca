import { describe, expect, it } from 'vitest'
import { createHostedReviewWriteLockStore } from './use-hosted-review-write-lock'

describe('createHostedReviewWriteLockStore', () => {
  it('admits only one synchronous write per review key until released', () => {
    const store = createHostedReviewWriteLockStore()
    const key = 'local::wt-1::github::42'
    expect(store.isHeld(key)).toBe(false)
    expect(store.take(key)).toBe(true)
    expect(store.take(key)).toBe(false)
    expect(store.isHeld(key)).toBe(true)
    expect(store.snapshot().has(key)).toBe(true)

    expect(store.release(key)).toBe(true)
    expect(store.release(key)).toBe(false)
    expect(store.isHeld(key)).toBe(false)
    expect(store.take(key)).toBe(true)
  })

  it('isolates locks across reviews, worktrees, and execution hosts', () => {
    const store = createHostedReviewWriteLockStore()
    const prA = 'local::wt-1::github::42'
    const prB = 'local::wt-2::github::99'
    const remoteSamePr = 'runtime:env-1::wt-1::github::42'

    expect(store.take(prA)).toBe(true)
    expect(store.isHeld(prB)).toBe(false)
    expect(store.isHeld(remoteSamePr)).toBe(false)

    expect(store.take(prB)).toBe(true)
    expect(store.take(remoteSamePr)).toBe(true)

    const beforeRelease = store.snapshot()
    expect(store.release(prA)).toBe(true)
    expect(store.isHeld(prA)).toBe(false)
    expect(store.isHeld(prB)).toBe(true)
    expect(store.isHeld(remoteSamePr)).toBe(true)
    // Snapshots stay immutable for React state updates.
    expect(beforeRelease.has(prA)).toBe(true)
    expect(store.snapshot().has(prA)).toBe(false)
  })
})
