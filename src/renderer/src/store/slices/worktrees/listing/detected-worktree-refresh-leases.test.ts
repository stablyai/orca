import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostQualifiedDetectedWorktreeResult } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { createDetectedWorktreeRefreshLeaseRegistry } from './detected-worktree-refresh-leases'

const LOCAL = { repoId: 'repo-1', executionHostId: 'local' as const }

function registry() {
  return createDetectedWorktreeRefreshLeaseRegistry({
    // Requests stay in flight, so every compatible lease can still join them.
    startProviderRequest: () => new Promise<HostQualifiedDetectedWorktreeResult>(() => {}),
    cancelProviderRequest: () => undefined
  })
}

describe('a provider request start shared by the leases that join it', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives a lease that joins later the request start, not its own join time', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10)
    const leases = registry()
    const first = leases.acquire('repo-1', LOCAL)
    clock.mockReturnValue(50)
    const joined = leases.acquire('repo-1', LOCAL)

    expect(joined.providerRequestId).toBe(first.providerRequestId)
    expect(joined.listingStartedAt).toBe(10)
  })

  it('keeps the start while many newer requests begin and after the first lease cancels', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10)
    const leases = registry()
    const first = leases.acquire('repo-1', LOCAL)
    for (let index = 0; index < 100; index++) {
      clock.mockReturnValue(20 + index)
      leases.acquire(`other-${index}`, { ...LOCAL, repoId: `other-${index}` })
    }
    // Another lease keeps the request alive, so cancelling the first does not end it.
    leases.acquire('repo-1', LOCAL)
    expect(first.release('superseded')).toBe('retained')
    clock.mockReturnValue(500)
    const joined = leases.acquire('repo-1', LOCAL)

    expect(joined.providerRequestId).toBe(first.providerRequestId)
    expect(joined.listingStartedAt).toBe(10)
  })

  it('starts a fresh request with its own start time', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10)
    const leases = registry()
    leases.acquire('repo-1', LOCAL)
    clock.mockReturnValue(40)
    const fresh = leases.acquire('repo-1', LOCAL, true)

    expect(fresh.listingStartedAt).toBe(40)
  })
})
