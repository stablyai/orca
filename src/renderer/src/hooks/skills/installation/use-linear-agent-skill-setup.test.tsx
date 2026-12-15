// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SkillDiscoveryResult } from '../../../../../shared/skills/discovery/skills'
import { invalidateInstalledAgentSkillDiscovery } from '../discovery/installed-agent-skill-discovery'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'
import { useLinearAgentSkillSetup } from './use-linear-agent-skill-setup'

const mocks = vi.hoisted(() => ({
  discoverSkillsForRuntimeTarget: vi.fn()
}))

vi.mock('@/runtime/skills/configuration/runtime-skills-client', () => ({
  discoverSkillsForRuntimeTarget: mocks.discoverSkillsForRuntimeTarget
}))

function discoveryWithLinear(installed: boolean): SkillDiscoveryResult {
  return {
    skills: installed
      ? [
          {
            id: 'orca-linear',
            name: 'orca-linear',
            bundledName: 'orca-linear',
            description: 'Linear skill',
            sourceKind: 'home',
            sourceLabel: '~/.agents/skills',
            rootPath: '/home/u/.agents/skills',
            directoryPath: '/home/u/.agents/skills/orca-linear',
            skillFilePath: '/home/u/.agents/skills/orca-linear/SKILL.md',
            installed: true,
            updatedAt: 1,
            providers: ['codex']
          }
        ]
      : [],
    sources: [
      {
        id: 'home-agents',
        label: '~/.agents/skills',
        path: '/home/u/.agents/skills',
        sourceKind: 'home',
        providers: ['codex'],
        owner: null,
        exists: true
      }
    ],
    scannedAt: 1
  }
}

const LOCAL_SCOPE: SettingsHostScope = { target: { kind: 'local' }, available: true }
const NILUX_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'nilux' },
  available: true
}
const REMOVED_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'gone' },
  available: false
}

describe('useLinearAgentSkillSetup host scoping', () => {
  beforeEach(() => {
    invalidateInstalledAgentSkillDiscovery()
    mocks.discoverSkillsForRuntimeTarget.mockReset()
    useAppStore.setState({
      activeRepoId: null,
      activeWorktreeId: null,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironments: [],
      runtimeStatusByEnvironmentId: new Map()
    })
  })

  afterEach(() => {
    cleanup()
    replaceRuntimeEnvironmentRevisions([])
    invalidateInstalledAgentSkillDiscovery()
  })

  it('scopes discovery and install target to the selected remote runtime without bleeding local state', async () => {
    mocks.discoverSkillsForRuntimeTarget.mockImplementation(async (target: RuntimeClientTarget) =>
      target.kind === 'local' ? discoveryWithLinear(true) : discoveryWithLinear(false)
    )

    const { result, rerender } = renderHook(
      ({ scope }: { scope: SettingsHostScope }) => useLinearAgentSkillSetup(scope),
      { initialProps: { scope: LOCAL_SCOPE } }
    )

    await waitFor(() => expect(result.current.skillInstalled).toBe(true))
    expect(result.current.bundledSkillTarget).toEqual({ kind: 'local' })

    rerender({ scope: NILUX_SCOPE })

    // Switching hosts immediately drops local's positive status before the remote RPC resolves.
    expect(result.current.skillInstalled).toBe(false)
    expect(result.current.bundledSkillTarget).toEqual({
      kind: 'environment',
      environmentId: 'nilux'
    })

    await waitFor(() => expect(result.current.skillLoading).toBe(false))
    expect(result.current.skillInstalled).toBe(false)
    expect(mocks.discoverSkillsForRuntimeTarget).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'nilux' },
      expect.objectContaining({ names: ['orca-linear', 'linear-tickets'], sourceKinds: ['home'] })
    )
  })

  it('drops stale in-flight local discovery results that settle after switching to a remote host', async () => {
    let resolveLocal!: (value: SkillDiscoveryResult) => void
    const localPromise = new Promise<SkillDiscoveryResult>((resolve) => {
      resolveLocal = resolve
    })
    mocks.discoverSkillsForRuntimeTarget.mockImplementation((target: RuntimeClientTarget) =>
      target.kind === 'local' ? localPromise : Promise.resolve(discoveryWithLinear(false))
    )

    const { result, rerender } = renderHook(
      ({ scope }: { scope: SettingsHostScope }) => useLinearAgentSkillSetup(scope),
      { initialProps: { scope: LOCAL_SCOPE } }
    )

    rerender({ scope: NILUX_SCOPE })
    await waitFor(() => expect(result.current.skillLoading).toBe(false))
    expect(result.current.skillInstalled).toBe(false)

    await act(async () => {
      resolveLocal(discoveryWithLinear(true))
      await localPromise
    })

    expect(result.current.skillInstalled).toBe(false)
  })

  it('marks disconnected remote hosts unverifiable instead of serving cached positive status', async () => {
    mocks.discoverSkillsForRuntimeTarget.mockResolvedValue(discoveryWithLinear(true))

    const { result } = renderHook(() => useLinearAgentSkillSetup(NILUX_SCOPE))
    await waitFor(() => expect(result.current.skillInstalled).toBe(true))

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 1000,
        snapshot: {
          environmentId: 'nilux',
          transport: 'disconnected',
          sequence: 1,
          checkedAt: 1000,
          status: null,
          verification: 'unavailable',
          pairingRevision: 1
        }
      })
    })

    await waitFor(() => {
      expect(result.current.skillInstalled).toBe(false)
      expect(result.current.skillUnverifiable).toBe(true)
    })
  })

  it('does not fall back to local when the selected host is unavailable or an unrelated workspace host is unresolved', async () => {
    useAppStore.setState({ activeWorktreeId: 'unresolved-wt' })
    mocks.discoverSkillsForRuntimeTarget.mockResolvedValue(discoveryWithLinear(false))

    const { result, rerender } = renderHook(
      ({ scope }: { scope: SettingsHostScope }) => useLinearAgentSkillSetup(scope),
      { initialProps: { scope: REMOVED_SCOPE } }
    )

    expect(result.current.available).toBe(false)
    expect(result.current.bundledSkillTarget).toBeNull()
    expect(result.current.skillInstalled).toBe(false)
    expect(result.current.installDisabled).toBe(true)
    expect(mocks.discoverSkillsForRuntimeTarget).not.toHaveBeenCalled()

    rerender({ scope: NILUX_SCOPE })
    await waitFor(() => expect(result.current.skillLoading).toBe(false))
    expect(result.current.bundledSkillTarget).toEqual({
      kind: 'environment',
      environmentId: 'nilux'
    })
    expect(mocks.discoverSkillsForRuntimeTarget).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'nilux' },
      expect.anything()
    )
  })

  it('isolates remote cache across disconnect/reconnect epochs and same-ID re-pairs', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 1 }])
    let niluxInstalled = true
    mocks.discoverSkillsForRuntimeTarget.mockImplementation(async (target: RuntimeClientTarget) =>
      target.kind === 'local' ? discoveryWithLinear(false) : discoveryWithLinear(niluxInstalled)
    )

    const { result, rerender } = renderHook(
      ({ scope }: { scope: SettingsHostScope }) => useLinearAgentSkillSetup(scope),
      { initialProps: { scope: NILUX_SCOPE } }
    )
    await waitFor(() => expect(result.current.skillInstalled).toBe(true))

    // Switch away to local while nilux disconnects and reconnects on a new connection epoch.
    rerender({ scope: LOCAL_SCOPE })
    await waitFor(() => expect(result.current.skillLoading).toBe(false))
    niluxInstalled = false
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

    // Switching back to nilux must NOT reuse pre-reconnect positive cache.
    rerender({ scope: NILUX_SCOPE })
    await waitFor(() => expect(result.current.skillLoading).toBe(false))
    expect(result.current.skillInstalled).toBe(false)

    // Verification blocked immediately marks the host unverifiable.
    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 3000,
        connectionGeneration: 2,
        snapshot: {
          environmentId: 'nilux',
          transport: 'ready',
          sequence: 3,
          checkedAt: 3000,
          status: null,
          verification: 'blocked',
          pairingRevision: 1
        }
      })
    })
    await waitFor(() => expect(result.current.skillUnverifiable).toBe(true))

    // Re-pair on the same ID with verified transport re-scans with the new pairingRevision.
    niluxInstalled = true
    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 4000,
        connectionGeneration: 3,
        snapshot: {
          environmentId: 'nilux',
          transport: 'ready',
          sequence: 4,
          checkedAt: 4000,
          status: null,
          verification: 'verified',
          pairingRevision: 2
        }
      })
      replaceRuntimeEnvironmentRevisions([{ id: 'nilux', createdAt: 1, pairingRevision: 2 }])
    })
    await waitFor(() => expect(result.current.skillInstalled).toBe(true))
  })
})
