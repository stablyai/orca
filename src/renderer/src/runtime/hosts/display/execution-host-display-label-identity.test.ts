import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { resolveHostDisplay } from '../../../../../shared/execution-host/host-display-resolution'
import {
  enqueueHostSettingOverridesWrite,
  getHostDisplayLabelOverrides,
  setHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  applyResolvedHostRename,
  clearRemovedHostDisplayLabel,
  hasHostDisplayLabelIdentityChanged,
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride,
  resolveRuntimeEnvironmentDisplayLabel
} from '@/components/sidebar/host-lifecycle/host-rename-remove'
import { useAppStore } from '@/store'
import {
  selectExecutionHostDisplayLabel,
  selectExecutionHostDisplayLabelOverride,
  selectHostRenameDerivedLabel
} from './execution-host-display-label'

afterEach(() => {
  vi.restoreAllMocks()
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeEnvironment(
  fields: Pick<PublicKnownRuntimeEnvironment, 'id' | 'name'> &
    Partial<PublicKnownRuntimeEnvironment>
): PublicKnownRuntimeEnvironment {
  return {
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Primary', endpoint: 'ws://127.0.0.1:1' }],
    preferredEndpointId: 'ep-1',
    ...fields
  }
}

function makeSettings(
  hostSettingOverrides: GlobalSettings['hostSettingOverrides']
): GlobalSettings {
  return createGlobalSettingsFixture({ hostSettingOverrides })
}

const managedEnv = makeEnvironment({
  id: 'env-managed',
  name: 'builder',
  orcadDeployment: {
    kind: 'ssh',
    sshTargetId: 'ssh-box',
    sshTargetGeneration: 1,
    localPort: 2222,
    remotePort: 2222
  }
})

const tunnelEnv = makeEnvironment({
  id: 'env-tunnel',
  name: 'tunneled-box',
  connectionDependency: 'ssh-tunnel',
  sshAccess: {
    sshTargetId: 'ssh-box',
    sshTargetGeneration: 1,
    localPort: 2223,
    remotePort: 2223,
    endpointId: 'ep-1',
    previousPreferredEndpointId: 'ep-1'
  }
})

const sshHostId = toSshExecutionHostId('ssh-box')
const runtimeHostId = toRuntimeExecutionHostId('env-managed')
const tunnelHostId = toRuntimeExecutionHostId('env-tunnel')

describe('managed-orcad twin display-label identity and reset invariants', () => {
  it('prefers the SSH override over a legacy runtime override on both routes without mutating stored conflicts', () => {
    const settings = {
      hostSettingOverrides: {
        [sshHostId]: { displayLabel: 'SSH Name', defaultWorktreeLocation: '/srv/ssh' },
        [runtimeHostId]: {
          displayLabel: 'Legacy Name',
          terminalRemotePredictiveEcho: 'always' as const
        }
      }
    }
    const sshTargetLabels = new Map([['ssh-box', 'Lab']])

    for (const managedKind of ['managed', 'relay'] as const) {
      const sshConnectionStates = new Map<string, SshConnectionState>([
        [
          'ssh-box',
          {
            targetId: 'ssh-box',
            status: 'connected',
            error: null,
            reconnectAttempt: 0,
            managedServer:
              managedKind === 'relay'
                ? { kind: 'relay', reason: 'deferred' }
                : { kind: 'managed', environmentId: 'env-managed' }
          }
        ]
      ])
      const registry = buildExecutionHostRegistry({
        repos: [],
        settings: null,
        runtimeEnvironments: [managedEnv],
        sshTargetLabels,
        sshConnectionStates,
        hostLabelOverrides: getHostDisplayLabelOverrides(settings)
      })
      const visible = registry.find((host) => !host.mergedIntoHostId && host.id !== 'local')
      expect(visible?.id).toBe(managedKind === 'relay' ? sshHostId : runtimeHostId)
      expect(visible?.label).toBe('SSH Name')
    }

    useAppStore.setState({
      settings: makeSettings(settings.hostSettingOverrides),
      runtimeEnvironments: [managedEnv],
      sshTargetLabels
    })
    const state = useAppStore.getState()
    expect(selectExecutionHostDisplayLabel(state, runtimeHostId)).toBe('SSH Name')
    expect(selectExecutionHostDisplayLabel(state, sshHostId)).toBe('SSH Name')
    // Stored conflict stays untouched until an explicit edit.
    expect(settings.hostSettingOverrides[runtimeHostId]?.displayLabel).toBe('Legacy Name')
  })

  it('writes one SSH override, clears legacy runtime displayLabel on save/reset, and keeps orphans and plain tunnels separate', () => {
    const sshTargetLabels = new Map([['ssh-box', 'Lab']])
    const live = { runtimeEnvironments: [managedEnv, tunnelEnv], sshTargetLabels }
    const fromRuntime = resolveHostDisplayLabelIdentity(runtimeHostId, live)
    const fromSsh = resolveHostDisplayLabelIdentity(sshHostId, live)
    expect(fromRuntime).toEqual({
      canonicalHostId: sshHostId,
      legacyRuntimeHostId: runtimeHostId,
      present: true
    })
    expect(fromSsh).toEqual(fromRuntime)

    // Plain SSH tunnels never merge with their SSH target.
    expect(resolveHostDisplayLabelIdentity(tunnelHostId, live)).toEqual({
      canonicalHostId: tunnelHostId,
      present: true
    })

    const initial = {
      hostSettingOverrides: {
        [sshHostId]: { defaultWorktreeLocation: '/srv/ssh' },
        [runtimeHostId]: {
          displayLabel: 'Legacy Name',
          terminalRemotePredictiveEcho: 'always' as const
        }
      }
    }
    expect(resolveHostDisplayLabelOverride(initial, fromRuntime)).toBe('Legacy Name')

    // Explicit save migrates to ssh:<targetId> and preserves unrelated preferences on both IDs.
    const saved = applyResolvedHostRename(initial, fromRuntime, '  Build Box  ')
    expect(saved.changed).toBe(true)
    expect(saved.nextOverrides).toEqual({
      [sshHostId]: { displayLabel: 'Build Box', defaultWorktreeLocation: '/srv/ssh' },
      [runtimeHostId]: { terminalRemotePredictiveEcho: 'always' }
    })

    // Unchanged save with no redundant legacy label performs no write.
    expect(
      applyResolvedHostRename({ hostSettingOverrides: saved.nextOverrides }, fromSsh, 'Build Box')
        .changed
    ).toBe(false)

    // Blank / reset clears displayLabel on both keys while preserving unrelated preferences.
    const reset = applyResolvedHostRename(
      { hostSettingOverrides: saved.nextOverrides },
      fromSsh,
      '   '
    )
    expect(reset.changed).toBe(true)
    expect(reset.nextOverrides).toEqual({
      [sshHostId]: { defaultWorktreeLocation: '/srv/ssh' },
      [runtimeHostId]: { terminalRemotePredictiveEcho: 'always' }
    })
  })

  it('detects mid-edit twin loss when the SSH target disappears while keeping the orphan runtime', () => {
    const withTwin = {
      runtimeEnvironments: [managedEnv],
      sshTargetLabels: new Map([['ssh-box', 'Lab']])
    }
    const orphanOnly = {
      runtimeEnvironments: [managedEnv],
      sshTargetLabels: new Map<string, string>()
    }

    const openedFromRuntime = resolveHostDisplayLabelIdentity(runtimeHostId, withTwin)
    const afterLossFromRuntime = resolveHostDisplayLabelIdentity(runtimeHostId, orphanOnly)
    expect(afterLossFromRuntime).toEqual({
      canonicalHostId: runtimeHostId,
      present: true
    })
    expect(hasHostDisplayLabelIdentityChanged(openedFromRuntime, afterLossFromRuntime)).toBe(true)

    const openedFromSsh = resolveHostDisplayLabelIdentity(sshHostId, withTwin)
    const afterLossFromSsh = resolveHostDisplayLabelIdentity(sshHostId, orphanOnly)
    expect(afterLossFromSsh).toEqual({
      canonicalHostId: sshHostId,
      present: false
    })
    expect(hasHostDisplayLabelIdentityChanged(openedFromSsh, afterLossFromSsh)).toBe(true)
  })

  it('preserves main fallbacks and descriptor deduplication when unrenamed and after reset', () => {
    const sshTargetLabels = new Map([['ssh-box', 'Lab']])
    useAppStore.setState({
      settings: makeSettings({}),
      runtimeEnvironments: [managedEnv],
      sshTargetLabels
    })
    const state = useAppStore.getState()
    // Global runtime readers keep environment.name rather than switching to the SSH label.
    expect(selectExecutionHostDisplayLabel(state, runtimeHostId)).toBe('builder')
    expect(selectHostRenameDerivedLabel(state, runtimeHostId)).toBe('Lab')
    // Unrenamed Settings row deduplicates machineName against environment.name (OS alone).
    const unrenamedOverride = selectExecutionHostDisplayLabelOverride(state, runtimeHostId)
    expect(
      resolveHostDisplay({
        name: unrenamedOverride ?? managedEnv.name,
        machineName: 'builder',
        platform: 'linux'
      }).descriptorLine
    ).toBe('Linux')

    // Once renamed, both global readers and descriptor reflect the custom name.
    useAppStore.setState({
      settings: makeSettings({ [sshHostId]: { displayLabel: 'Custom Box' } })
    })
    const renamedState = useAppStore.getState()
    expect(selectExecutionHostDisplayLabel(renamedState, runtimeHostId)).toBe('Custom Box')
    const renamedOverride = selectExecutionHostDisplayLabelOverride(renamedState, runtimeHostId)
    expect(
      resolveHostDisplay({
        name: renamedOverride ?? managedEnv.name,
        machineName: 'builder',
        platform: 'linux'
      }).descriptorLine
    ).toBe('Linux · builder')
  })

  it('awaits removal label cleanup, preserves surviving twins, and surfaces write failures separately', async () => {
    let written: unknown = null
    const cleared = await clearRemovedHostDisplayLabel(
      {
        settings: {
          hostSettingOverrides: {
            [sshHostId]: { displayLabel: 'Keep SSH' },
            [runtimeHostId]: { displayLabel: 'Drop Runtime', defaultWorktreeLocation: '/srv' }
          }
        },
        updateSettingsOrThrow: async (updates) => {
          written = updates.hostSettingOverrides
        }
      },
      runtimeHostId
    )
    expect(cleared).toBe(true)
    expect(written).toEqual({
      [sshHostId]: { displayLabel: 'Keep SSH' },
      [runtimeHostId]: { defaultWorktreeLocation: '/srv' }
    })

    const rejectingState = {
      settings: { hostSettingOverrides: { [runtimeHostId]: { displayLabel: 'Drop Runtime' } } },
      updateSettingsOrThrow: async () => {
        throw new Error('Disk full')
      }
    }
    await expect(clearRemovedHostDisplayLabel(rejectingState, runtimeHostId)).rejects.toThrow(
      'Disk full'
    )

    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const ok = await clearRemovedHostDisplayLabel(rejectingState, runtimeHostId, {
      displayName: 'builder'
    })
    expect(ok).toBe(false)
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('builder'))
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('Disk full'))
  })

  it('propagates parent renames to relayed WSL hosts and keeps direct-pairing reads and edits on the same identity', () => {
    const pairedWin = makeEnvironment({ id: 'win', name: 'Desk PC' })
    const directUbuntu = makeEnvironment({ id: 'direct-ubuntu', name: 'Ubuntu Direct' })
    const relayedId = 'relayed-wsl:win:Ubuntu'
    const relayedHostId = toRuntimeExecutionHostId(relayedId)
    const directHostId = toRuntimeExecutionHostId('direct-ubuntu')
    const winHostId = toRuntimeExecutionHostId('win')

    setRelayedWslHosts([
      {
        environmentId: relayedId,
        pairedEnvironmentId: 'win',
        pairedName: 'Desk PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        installationId: 'inst-ubuntu',
        runtimeId: 'rt-1'
      }
    ])

    // Parent renamed -> relayed WSL composite reflects parent's new display name.
    useAppStore.setState({
      settings: makeSettings({ [winHostId]: { displayLabel: 'Work PC' } }),
      runtimeEnvironments: [pairedWin, directUbuntu]
    })
    expect(selectExecutionHostDisplayLabel(useAppStore.getState(), relayedHostId)).toBe(
      'Ubuntu on Work PC'
    )

    const registryParentRenamed = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [pairedWin],
      hostLabelOverrides: getHostDisplayLabelOverrides(useAppStore.getState().settings)
    })
    expect(registryParentRenamed.find((host) => host.id === relayedHostId)?.label).toBe(
      'Ubuntu on Work PC'
    )

    // Independent rename on the relayed distro wins over the parent composite, and does not
    // silently diverge direct-pairing reads from editor identity.
    useAppStore.setState({
      settings: makeSettings({
        [winHostId]: { displayLabel: 'Work PC' },
        [relayedHostId]: { displayLabel: 'Linux Dev' }
      })
    })
    const state = useAppStore.getState()
    expect(selectExecutionHostDisplayLabel(state, relayedHostId)).toBe('Linux Dev')
    expect(selectExecutionHostDisplayLabelOverride(state, directHostId)).toBe(
      resolveHostDisplayLabelOverride(
        state.settings,
        resolveHostDisplayLabelIdentity(directHostId, state)
      )
    )
  })

  it('keeps a folded relayed WSL entry own override in the registry instead of replacing it with the direct row override', () => {
    const pairedWin = makeEnvironment({ id: 'win', name: 'Desk PC' })
    const directUbuntu = makeEnvironment({ id: 'direct-ubuntu', name: 'Ubuntu Direct' })
    const relayedId = 'relayed-wsl:win:Ubuntu'
    const relayedHostId = toRuntimeExecutionHostId(relayedId)
    const directHostId = toRuntimeExecutionHostId('direct-ubuntu')
    const statusFor = (environmentId: string, installationId: string, runtimeId: string) => {
      const status: RuntimeStatus = {
        runtimeId,
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [],
        hostDescriptor: { installationId }
      }
      return runtimeEnvironmentStatusFromSnapshot({
        environmentId,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1,
        status,
        verification: 'verified',
        transport: 'ready'
      })
    }

    setRelayedWslHosts([
      {
        environmentId: relayedId,
        pairedEnvironmentId: 'win',
        pairedName: 'Desk PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        installationId: 'inst-ubuntu',
        runtimeId: 'rt-1'
      }
    ])

    const settings = {
      hostSettingOverrides: {
        [directHostId]: { displayLabel: 'Direct Name' },
        [relayedHostId]: { displayLabel: 'Relayed Name' }
      }
    }
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [pairedWin, directUbuntu],
      runtimeStatusByEnvironmentId: new Map([
        ['win', statusFor('win', 'inst-win', 'rt-win')],
        ['direct-ubuntu', statusFor('direct-ubuntu', 'inst-ubuntu', 'rt-1')]
      ]),
      hostLabelOverrides: getHostDisplayLabelOverrides(settings)
    })

    expect(registry.find((host) => host.id === directHostId)?.label).toBe('Direct Name')
    expect(registry.find((host) => host.id === relayedHostId)?.mergedIntoHostId).toBe(directHostId)
    expect(registry.find((host) => host.id === relayedHostId)?.label).toBe('Relayed Name')
  })

  it('falls back to the returned environment name when the catalog has not reloaded yet while preserving saved overrides', () => {
    const fresh = makeEnvironment({ id: 'env-fresh', name: 'Fresh Server' })
    const freshHostId = toRuntimeExecutionHostId('env-fresh')
    expect(
      resolveRuntimeEnvironmentDisplayLabel(
        { settings: makeSettings({}), runtimeEnvironments: [], sshTargetLabels: new Map() },
        fresh
      )
    ).toBe('Fresh Server')

    expect(
      resolveRuntimeEnvironmentDisplayLabel(
        {
          settings: makeSettings({ [freshHostId]: { displayLabel: 'Custom Fresh' } }),
          runtimeEnvironments: [],
          sshTargetLabels: new Map()
        },
        fresh
      )
    ).toBe('Custom Fresh')
  })

  it('serializes overlapping rename, preference override, and removal cleanup writes so none drops another', async () => {
    const hostX = toRuntimeExecutionHostId('env-x')
    const hostY = toRuntimeExecutionHostId('env-y')
    const hostZ = toRuntimeExecutionHostId('env-z')
    let persisted: GlobalSettings['hostSettingOverrides'] = {
      [hostY]: { displayLabel: 'Departing Y' }
    }
    const firstWriteGate = Promise.withResolvers<void>()
    let writeCount = 0

    const stateReader = () => ({
      settings: { hostSettingOverrides: persisted },
      updateSettingsOrThrow: async (updates: Pick<GlobalSettings, 'hostSettingOverrides'>) => {
        writeCount += 1
        if (writeCount === 1) {
          await firstWriteGate.promise
        }
        persisted = updates.hostSettingOverrides
      }
    })

    const renamePromise = enqueueHostSettingOverridesWrite(async () => {
      const state = stateReader()
      const { nextOverrides } = applyResolvedHostRename(
        state.settings,
        { canonicalHostId: hostX },
        'Renamed X'
      )
      await state.updateSettingsOrThrow({ hostSettingOverrides: nextOverrides })
    })
    const workDirPromise = enqueueHostSettingOverridesWrite(async () => {
      const state = stateReader()
      await state.updateSettingsOrThrow({
        hostSettingOverrides: setHostSettingOverride(
          state.settings,
          hostZ,
          'defaultWorktreeLocation',
          '/srv/worktrees'
        )
      })
    })
    const cleanupPromise = clearRemovedHostDisplayLabel(stateReader, hostY)

    await Promise.resolve()
    firstWriteGate.resolve()
    await Promise.all([renamePromise, workDirPromise, cleanupPromise])

    expect(persisted).toEqual({
      [hostX]: { displayLabel: 'Renamed X' },
      [hostZ]: { defaultWorktreeLocation: '/srv/worktrees' }
    })
  })
})
