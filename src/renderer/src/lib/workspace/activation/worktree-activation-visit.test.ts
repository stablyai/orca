import { afterEach, expect, it, vi } from 'vitest'
import { visitStampsFor } from './worktree-activation-visit'

afterEach(() => {
  vi.useRealTimers()
})

it('stamps the workspace being left when asked, so leaving counts as a visit', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  const previous = { worktreeId: 'a', hostId: null }

  expect(visitStampsFor('b', previous)).toEqual([['b']])
  expect(visitStampsFor('b', previous, undefined, true)).toEqual([
    ['a', 999_999, undefined],
    ['b', 1_000_000]
  ])
})
