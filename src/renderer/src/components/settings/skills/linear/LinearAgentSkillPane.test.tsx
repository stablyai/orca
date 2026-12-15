// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SkillDiscoveryResult } from '../../../../../../shared/skills/discovery/skills'
import type { BundledSkillPlan } from '../../../../../../shared/skills/bundled/bundled-skill-plan'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { invalidateInstalledAgentSkillDiscovery } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import { useAppStore } from '@/store'
import { LinearAgentSkillPane } from './LinearAgentSkillPane'

const mocks = vi.hoisted(() => ({
  discoverSkillsForRuntimeTarget: vi.fn(),
  planBundledSkillsOnTarget: vi.fn(),
  executeBundledSkillsOnTarget: vi.fn(),
  linearStatusOfHost: vi.fn(),
  readHostSettings: vi.fn()
}))

vi.mock('@/runtime/skills/configuration/runtime-skills-client', () => ({
  discoverSkillsForRuntimeTarget: mocks.discoverSkillsForRuntimeTarget
}))

vi.mock('@/runtime/skills/bundled/runtime-bundled-skills-client', () => ({
  planBundledSkillsOnTarget: mocks.planBundledSkillsOnTarget,
  executeBundledSkillsOnTarget: mocks.executeBundledSkillsOnTarget
}))

vi.mock('@/runtime/linear/runtime-linear-account-client', () => ({
  linearStatusOfHost: mocks.linearStatusOfHost,
  linearConnectForTarget: vi.fn(),
  linearTestConnectionForTarget: vi.fn(),
  linearDisconnectForTarget: vi.fn()
}))

vi.mock('../../host-scope/host-settings-read', () => ({
  HOST_SETTINGS_TIMEOUT_MS: 5_000,
  readHostSettings: mocks.readHostSettings
}))

function discoveryResult(installed: boolean): SkillDiscoveryResult {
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

function makePlan(installed: boolean, homeDirectory: string): BundledSkillPlan {
  return {
    scope: 'global',
    planDigest: installed ? 'digest-keep' : 'digest-write',
    homeDirectory,
    skills: [
      {
        name: 'orca-linear',
        digest: 'skill-digest',
        ops: [
          {
            kind: installed ? 'keep' : 'write',
            role: 'agent',
            path: `${homeDirectory}/.agents/skills/orca-linear`,
            agents: ['codex'],
            observed: installed
              ? { kind: 'folder', entries: [], skillDigest: 'skill-digest' }
              : { kind: 'absent' },
            cleanup: []
          }
        ]
      }
    ]
  }
}

const LOCAL_SCOPE: SettingsHostScope = { target: { kind: 'local' }, available: true }
const NILUX_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'nilux' },
  available: true
}
const UNAVAILABLE_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'gone' },
  available: false
}

describe('LinearAgentSkillPane host scoping', () => {
  beforeEach(() => {
    invalidateInstalledAgentSkillDiscovery()
    vi.clearAllMocks()
    mocks.readHostSettings.mockReturnValue({
      result: Promise.resolve({ settings: { hostSettingWrites: ['linear'] } }),
      release: () => {}
    })
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        activeRuntimeEnvironmentId: null,
        visibleTaskProviders: ['linear']
      }),
      linearStatus: {
        connected: true,
        viewer: {
          displayName: 'Local',
          email: 'l@example.com',
          organizationName: 'Local Org'
        }
      },
      linearStatusChecked: true,
      linearStatusContextKey: 'local#0',
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironments: [
        {
          id: 'nilux',
          name: 'nilux',
          endpoints: [],
          lastUsedAt: null,
          runtimeId: null,
          preferredEndpointId: 'ep-1',
          createdAt: 1,
          updatedAt: 1
        }
      ],
      runtimeStatusByEnvironmentId: new Map()
    })
  })

  afterEach(() => {
    cleanup()
    invalidateInstalledAgentSkillDiscovery()
  })

  it('shows remote skill as not installed and installs onto nilux when switching from local', async () => {
    let niluxInstalled = false
    mocks.linearStatusOfHost.mockResolvedValue({
      connected: true,
      viewer: {
        displayName: 'Remote',
        email: 'r@example.com',
        organizationName: 'Remote Org'
      }
    })
    mocks.discoverSkillsForRuntimeTarget.mockImplementation(async (target: RuntimeClientTarget) =>
      target.kind === 'local' ? discoveryResult(true) : discoveryResult(niluxInstalled)
    )
    mocks.planBundledSkillsOnTarget.mockImplementation(
      async (target: { kind: string; environmentId?: string }) => ({
        kind: 'plan',
        plan:
          target.kind === 'local'
            ? makePlan(true, '/Users/local')
            : makePlan(niluxInstalled, '/home/nilux')
      })
    )
    mocks.executeBundledSkillsOnTarget.mockImplementation(async () => {
      niluxInstalled = true
      return {
        planDigest: 'digest-write',
        skills: [
          {
            name: 'orca-linear',
            status: 'ran',
            ops: [{ kind: 'write', path: '/home/nilux/.agents/skills/orca-linear', status: 'done' }]
          }
        ]
      }
    })

    const view = render(<LinearAgentSkillPane hostScope={LOCAL_SCOPE} />)

    await waitFor(() => expect(screen.getByText('All set')).toBeTruthy())

    view.rerender(<LinearAgentSkillPane hostScope={NILUX_SCOPE} />)

    await waitFor(() => expect(screen.getByText('2 of 3 ready')).toBeTruthy())
    expect(screen.queryByText('All set')).toBeNull()

    const installButton = await screen.findByRole('button', { name: /Install/ })
    fireEvent.click(installButton)

    await waitFor(() =>
      expect(mocks.executeBundledSkillsOnTarget).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'nilux' },
        'digest-write',
        { names: ['orca-linear'] }
      )
    )
    await waitFor(() => expect(screen.getByText('All set')).toBeTruthy())
  })

  it('shows Unavailable instead of All set when the selected remote host cannot be reached', async () => {
    mocks.linearStatusOfHost.mockRejectedValue(new Error('host offline'))
    mocks.discoverSkillsForRuntimeTarget.mockRejectedValue(new Error('host offline'))
    mocks.planBundledSkillsOnTarget.mockRejectedValue(new Error('host offline'))

    render(<LinearAgentSkillPane hostScope={NILUX_SCOPE} />)

    await waitFor(() => expect(screen.getByText('Unavailable')).toBeTruthy())
    expect(screen.queryByText('All set')).toBeNull()
  })

  it('renders unavailable notice without querying local when the picked host is no longer saved', () => {
    render(<LinearAgentSkillPane hostScope={UNAVAILABLE_SCOPE} />)

    expect(
      screen.getByText(
        'This server is no longer saved, so nothing can be shown for it. Choose another host at the top of Settings.'
      )
    ).toBeTruthy()
    expect(mocks.discoverSkillsForRuntimeTarget).not.toHaveBeenCalled()
    expect(mocks.linearStatusOfHost).not.toHaveBeenCalled()
  })

  it('drops All set when a connected remote host disconnects mid-session and re-reads on reconnect', async () => {
    const readyStatus = {
      runtimeId: 'rt-nilux',
      rendererGraphEpoch: 1,
      graphStatus: 'ready' as const,
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    }
    useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
      status: readyStatus,
      checkedAt: 500,
      connectionGeneration: 1,
      snapshot: {
        environmentId: 'nilux',
        transport: 'ready',
        sequence: 1,
        checkedAt: 500,
        status: readyStatus,
        verification: 'verified',
        pairingRevision: 1
      }
    })
    mocks.linearStatusOfHost.mockResolvedValue({
      connected: true,
      viewer: {
        displayName: 'Remote',
        email: 'r@example.com',
        organizationName: 'Remote Org'
      }
    })
    mocks.discoverSkillsForRuntimeTarget.mockResolvedValue(discoveryResult(true))
    mocks.planBundledSkillsOnTarget.mockResolvedValue({
      kind: 'plan',
      plan: makePlan(true, '/home/nilux')
    })

    render(<LinearAgentSkillPane hostScope={NILUX_SCOPE} />)
    await waitFor(() => expect(screen.getByText('All set')).toBeTruthy())
    expect(mocks.linearStatusOfHost).toHaveBeenCalledTimes(1)

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: null,
        checkedAt: 1000,
        connectionGeneration: 1,
        snapshot: {
          environmentId: 'nilux',
          transport: 'disconnected',
          sequence: 2,
          checkedAt: 1000,
          status: null,
          verification: 'unavailable',
          pairingRevision: 1
        }
      })
    })
    await waitFor(() => expect(screen.getByText('Unavailable')).toBeTruthy())
    expect(screen.queryByText('All set')).toBeNull()

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('nilux', {
        status: readyStatus,
        checkedAt: 2000,
        connectionGeneration: 2,
        snapshot: {
          environmentId: 'nilux',
          transport: 'ready',
          sequence: 3,
          checkedAt: 2000,
          status: readyStatus,
          verification: 'verified',
          pairingRevision: 1
        }
      })
    })
    await waitFor(() => expect(screen.getByText('All set')).toBeTruthy())
    expect(mocks.linearStatusOfHost).toHaveBeenCalledTimes(2)
  })
})
