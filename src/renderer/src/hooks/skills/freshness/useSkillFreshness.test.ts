// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'

const mocks = vi.hoisted(() => ({
  planBundledSkillsOnTarget: vi.fn()
}))

vi.mock('@/runtime/skills/bundled/runtime-bundled-skills-client', () => ({
  planBundledSkillsOnTarget: mocks.planBundledSkillsOnTarget
}))

import { evictSkillFreshnessForRuntimeEnvironments, useSkillFreshness } from './useSkillFreshness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'

const PLAN_WRAPPER =
  "Error invoking remote method 'skills:bundledPlan': Error: EACCES: permission denied, open '/home/u/.orca/skills'"

function makePlan(homeDirectory: string, digest: string): BundledSkillPlan {
  return {
    scope: 'global',
    planDigest: digest,
    homeDirectory,
    skills: []
  }
}

describe('useSkillFreshness', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    replaceRuntimeEnvironmentRevisions([])
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
    evictSkillFreshnessForRuntimeEnvironments(['nilux'])
  })

  it('shows the check failure without the Electron IPC wrapper', async () => {
    mocks.planBundledSkillsOnTarget.mockRejectedValue(new Error(PLAN_WRAPPER))
    const { result } = renderHook(() => useSkillFreshness({ kind: 'local' }))

    await waitFor(() =>
      expect(result.current.error).toBe("EACCES: permission denied, open '/home/u/.orca/skills'")
    )
  })

  it('isolates simultaneous local and remote targets, avoids probing on eviction, and re-plans on re-pair', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 1 }])
    const localPlan = makePlan('/Users/local', 'digest-local')
    const niluxPlan1 = makePlan('/home/nilux', 'digest-nilux-1')
    const niluxPlan2 = makePlan('/home/nilux-repaired', 'digest-nilux-2')
    let niluxCalls = 0
    mocks.planBundledSkillsOnTarget.mockImplementation(
      async (target: { kind: string; environmentId?: string }) => {
        if (target.kind === 'local') {
          return { kind: 'plan', plan: localPlan }
        }
        niluxCalls += 1
        return { kind: 'plan', plan: niluxCalls === 1 ? niluxPlan1 : niluxPlan2 }
      }
    )

    const localHook = renderHook(() => useSkillFreshness({ kind: 'local' }))
    const remoteHook = renderHook(() =>
      useSkillFreshness({ kind: 'environment', environmentId: 'nilux' })
    )

    await waitFor(() => expect(localHook.result.current.plan?.planDigest).toBe('digest-local'))
    await waitFor(() => expect(remoteHook.result.current.plan?.planDigest).toBe('digest-nilux-1'))
    expect(localHook.result.current.plan?.planDigest).toBe('digest-local')
    expect(niluxCalls).toBe(1)

    // Eviction clears stale cache without firing an RPC to a potentially removed host or getting stuck loading.
    act(() => {
      evictSkillFreshnessForRuntimeEnvironments(['nilux'])
    })
    expect(niluxCalls).toBe(1)
    expect(remoteHook.result.current.plan).toBeNull()
    expect(remoteHook.result.current.loading).toBe(false)
    expect(localHook.result.current.plan?.planDigest).toBe('digest-local')

    // Re-pairing bumps pairingRevision, producing a new targetKey and fresh plan.
    act(() => {
      replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 2 }])
    })
    await waitFor(() => expect(remoteHook.result.current.plan?.planDigest).toBe('digest-nilux-2'))
    expect(localHook.result.current.plan?.planDigest).toBe('digest-local')
  })

  it('prevents an out-of-order pre-eviction plan from overwriting a newer plan', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 1 }])
    let resolveSlow!: (value: { kind: 'plan'; plan: BundledSkillPlan }) => void
    const slowPromise = new Promise<{ kind: 'plan'; plan: BundledSkillPlan }>((resolve) => {
      resolveSlow = resolve
    })
    let callIndex = 0
    mocks.planBundledSkillsOnTarget.mockImplementation(() => {
      callIndex += 1
      if (callIndex === 1) {
        return slowPromise
      }
      return Promise.resolve({ kind: 'plan', plan: makePlan('/home/nilux-fresh', 'digest-fresh') })
    })

    const { result } = renderHook(() =>
      useSkillFreshness({ kind: 'environment', environmentId: 'nilux' })
    )
    await waitFor(() => expect(callIndex).toBe(1))

    act(() => {
      evictSkillFreshnessForRuntimeEnvironments(['nilux'])
    })
    await act(async () => {
      await result.current.refresh()
    })
    await waitFor(() => expect(result.current.plan?.planDigest).toBe('digest-fresh'))

    await act(async () => {
      resolveSlow({ kind: 'plan', plan: makePlan('/home/nilux-stale', 'digest-stale') })
      await slowPromise
    })
    expect(result.current.plan?.planDigest).toBe('digest-fresh')
    // Evicted in-flight request must not trigger a spurious re-probe when it resolves.
    expect(callIndex).toBe(2)
  })

  it('drops cached plan when a remote host disconnects or is blocked, and re-plans on reconnect', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 1 }])
    let callIndex = 0
    mocks.planBundledSkillsOnTarget.mockImplementation(async () => {
      callIndex += 1
      return {
        kind: 'plan',
        plan: makePlan('/home/nilux', callIndex === 1 ? 'digest-before' : 'digest-after')
      }
    })

    const { result } = renderHook(() =>
      useSkillFreshness({ kind: 'environment', environmentId: 'nilux' })
    )
    await waitFor(() => expect(result.current.plan?.planDigest).toBe('digest-before'))

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 1000,
        snapshot: {
          environmentId: 'nilux',
          transport: 'ready',
          sequence: 1,
          checkedAt: 1000,
          status: null,
          verification: 'blocked',
          pairingRevision: 1
        }
      })
    })
    await waitFor(() => {
      expect(result.current.plan).toBeNull()
      expect(result.current.error).toBeTruthy()
    })

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 2000,
        connectionGeneration: 2,
        snapshot: {
          environmentId: 'nilux',
          transport: 'ready',
          sequence: 2,
          checkedAt: 2000,
          status: null,
          verification: 'verified',
          pairingRevision: 1
        }
      })
    })
    await waitFor(() => expect(result.current.plan?.planDigest).toBe('digest-after'))
    expect(result.current.error).toBeNull()

    // Explicit refresh after reconnect only probes the active epoch, never dead pre-reconnect epochs.
    const callsBeforeRefresh = callIndex
    await act(async () => {
      await result.current.refresh()
    })
    expect(callIndex).toBe(callsBeforeRefresh + 1)
  })
})
