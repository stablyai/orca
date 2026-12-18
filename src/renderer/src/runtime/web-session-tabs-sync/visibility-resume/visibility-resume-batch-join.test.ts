// Hosts woken one at a time while hidden join one resume batch, so a later wake never drops an
// earlier host's pending inventory (#70636).
import { describe, expect, it } from 'vitest'
import { joinVisibilityResumeBatch } from './visibility-resume-batch'
import type { VisibilityResumeBatch, VisibilityResumeEnvironment } from './visibility-resume-types'

function environment(worktree: string, inventoryReceived = false): VisibilityResumeEnvironment {
  return {
    trackedWorktrees: [
      { worktree, freshness: { publicationEpoch: 'epoch-1', snapshotVersion: 1 } }
    ],
    inventoryReceived,
    latestInventoryReceivedFrame: 0,
    pendingMissingWorktrees: new Set(),
    expectedEnvironmentConnectionGeneration: 1,
    expectedTrackingGeneration: 0
  }
}

function batch(entries: [string, VisibilityResumeEnvironment][]): VisibilityResumeBatch {
  return {
    visibilityGeneration: 2,
    environments: new Map(entries),
    pendingInventoryCount: entries.filter(([, env]) => !env.inventoryReceived).length,
    pendingMissingByWorktree: new Map(),
    deferredRepairWorktrees: new Set(),
    trackedWorktreeIds: new Set(
      entries.flatMap(([, env]) => env.trackedWorktrees.map((t) => t.worktree))
    ),
    reapplyableSnapshotsByKey: new Map()
  }
}

describe('joinVisibilityResumeBatch', () => {
  it("keeps an earlier host's pending resume when another host joins", () => {
    const running = batch([['env-a', environment('wt-a')]])
    joinVisibilityResumeBatch(running, batch([['env-b', environment('wt-b')]]))
    expect([...running.environments.keys()]).toEqual(['env-a', 'env-b'])
    expect(running.pendingInventoryCount).toBe(2)
    expect([...running.trackedWorktreeIds]).toEqual(['wt-a', 'wt-b'])
  })

  it('awaits a fresh inventory from a host woken again after its first one arrived', () => {
    const first = environment('wt-a', true)
    first.pendingMissingWorktrees.add('wt-gone')
    const running = batch([['env-a', first]])
    joinVisibilityResumeBatch(running, batch([['env-a', environment('wt-a')]]))
    expect(running.pendingInventoryCount).toBe(1)
    expect(running.environments.get('env-a')!.inventoryReceived).toBe(false)
    expect([...running.environments.get('env-a')!.pendingMissingWorktrees]).toEqual(['wt-gone'])
  })
})
