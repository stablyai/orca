import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  holdsWatchedWorktreeStructure,
  runOrcaWorktreeMutation,
  WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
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

it('holds slow removals past the default create cap and resets the cap for follow-up creates', async () => {
  let finish!: () => void
  const removal = runOrcaWorktreeMutation(
    'slow-remove-repo',
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    { maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS }
  )

  vi.setSystemTime(30_000)
  expect(holdsWatchedWorktreeStructure('slow-remove-repo')).toBe(true)

  finish()
  await removal
  expect(holdsWatchedWorktreeStructure('slow-remove-repo')).toBe(true)

  // A create burst entering during the removal's settle window gets the normal 13 s cap, not 63 s.
  vi.setSystemTime(31_000)
  for (let create = 0; create < 7; create += 1) {
    await createTakingOneSecond('slow-remove-repo')
    vi.setSystemTime(Date.now() + 1_000)
  }
  expect(holdsWatchedWorktreeStructure('slow-remove-repo')).toBe(false)

  // A stuck removal past its own cap releases and stays released through settle.
  vi.setSystemTime(100_000)
  let finishStuck!: () => void
  const stuck = runOrcaWorktreeMutation(
    'stuck-remove-repo',
    () =>
      new Promise<void>((resolve) => {
        finishStuck = resolve
      }),
    { maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS }
  )
  vi.setSystemTime(100_000 + WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS)
  expect(holdsWatchedWorktreeStructure('stuck-remove-repo')).toBe(false)
  finishStuck()
  await stuck
  expect(holdsWatchedWorktreeStructure('stuck-remove-repo')).toBe(false)

  // A removal joining an already-expired create-burst hold must not re-arm it before settle.
  vi.setSystemTime(200_000)
  for (let create = 0; create < 7; create += 1) {
    await createTakingOneSecond('expired-burst-repo')
    vi.setSystemTime(Date.now() + 1_000)
  }
  expect(holdsWatchedWorktreeStructure('expired-burst-repo')).toBe(false)
  let finishJoined!: () => void
  const joined = runOrcaWorktreeMutation(
    'expired-burst-repo',
    () =>
      new Promise<void>((resolve) => {
        finishJoined = resolve
      }),
    { maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS }
  )
  expect(holdsWatchedWorktreeStructure('expired-burst-repo')).toBe(false)
  finishJoined()
  await joined
  expect(holdsWatchedWorktreeStructure('expired-burst-repo')).toBe(false)
})
