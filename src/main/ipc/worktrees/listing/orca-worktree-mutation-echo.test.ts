import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  holdsWatchedWorktreeStructure,
  runOrcaWorktreeMutation
} from './orca-worktree-mutation-echo'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
})

afterEach(() => {
  vi.useRealTimers()
})

async function createTakingOneSecond(repoId: string): Promise<void> {
  await runOrcaWorktreeMutation(repoId, async () => {
    vi.setSystemTime(Date.now() + 1_000)
  })
}

// Back-to-back creates must not keep a repo's external structural changes from the renderer.
it('caps one continuous hold across a burst of creates until the repo settles', async () => {
  const holds: boolean[] = []
  // A create every 2 s, each starting before the previous one's echoes settle.
  for (let create = 0; create < 9; create += 1) {
    await createTakingOneSecond('burst-repo')
    holds.push(holdsWatchedWorktreeStructure('burst-repo'))
    vi.setSystemTime(Date.now() + 1_000)
  }
  // Ends at 1, 3, ... 17 s: held until the 13 s cap, then released for the rest of the burst.
  expect(holds).toEqual([true, true, true, true, true, true, false, false, false])
  expect(holdsWatchedWorktreeStructure('other-repo')).toBe(false)

  // Once the burst fully settles, the next create holds again.
  vi.setSystemTime(Date.now() + 3_000)
  expect(holdsWatchedWorktreeStructure('burst-repo')).toBe(false)
  await createTakingOneSecond('burst-repo')
  expect(holdsWatchedWorktreeStructure('burst-repo')).toBe(true)
})
