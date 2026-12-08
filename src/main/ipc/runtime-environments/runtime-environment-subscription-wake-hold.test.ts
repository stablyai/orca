// A stream (tabs, statuses) opened while the recipe VM is already waking waits for that wake, as a
// call does, instead of being refused at once and left to the renderer's backoff (a slow wake then
// left the woken pane dead).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ENVIRONMENT = { id: 'env-vm', pairingRevision: 1, createdAt: 0 }
const wake = vi.hoisted(() => {
  const state: { waker: { awaitWake?: unknown } | null } = { waker: { awaitWake: vi.fn() } }
  return Object.assign(state, { awaitInFlight: vi.fn(async () => null) })
})

vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: () => ENVIRONMENT
}))
vi.mock('../../runtime/workspaces/sleep/recipe-vm-waker-registry', () => ({
  getRecipeVmWaker: () => wake.waker
}))
vi.mock('./managed-orcad/runtime-environment-recipe-vm-wake-hold', () => ({
  RECIPE_VM_IN_FLIGHT_WAKE_HOLD_MS: 60_000,
  awaitRecipeVmInFlightWake: wake.awaitInFlight
}))

import { holdSubscriptionForRecipeVmWake } from './managed-orcad/runtime-environment-subscribed-wake'

describe('a subscription opened while the VM wakes', () => {
  beforeEach(() => {
    wake.awaitInFlight.mockClear()
    wake.waker = { awaitWake: vi.fn() }
  })

  it('waits for the in-flight wake (the in-flight maximum, or less if its caller says so)', async () => {
    await holdSubscriptionForRecipeVmWake(
      '/user-data',
      'env-vm',
      undefined,
      'session.tabs.subscribe'
    )
    expect(wake.awaitInFlight).toHaveBeenCalledWith('/user-data', ENVIRONMENT, 60_000, undefined)
    await holdSubscriptionForRecipeVmWake(
      '/user-data',
      'env-vm',
      { recipeVmHoldMs: 2_000 },
      'session.tabs.subscribe'
    )
    expect(wake.awaitInFlight).toHaveBeenLastCalledWith('/user-data', ENVIRONMENT, 2_000, undefined)
  })

  it('does not hold a stream that opens the workspace (that one wakes it in its own preparation)', async () => {
    await holdSubscriptionForRecipeVmWake('/user-data', 'env-vm', undefined, 'worktree.activate')
    expect(wake.awaitInFlight).not.toHaveBeenCalled()
  })

  it('reads nothing when no recipe VM waker is registered', async () => {
    wake.waker = null
    await holdSubscriptionForRecipeVmWake(
      '/user-data',
      'env-vm',
      undefined,
      'session.tabs.subscribe'
    )
    expect(wake.awaitInFlight).not.toHaveBeenCalled()
  })
})
