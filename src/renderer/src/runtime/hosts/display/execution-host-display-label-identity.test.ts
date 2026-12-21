import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { resolveHostDisplay } from '../../../../../shared/execution-host/host-display-resolution'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  applyResolvedHostRename,
  clearRemovedHostDisplayLabel,
  hasHostDisplayLabelIdentityChanged,
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride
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

const managedEnv = {
  id: 'env-managed',
  name: 'builder',
  orcadDeployment: { kind: 'ssh', sshTargetId: 'ssh-box' }
} as unknown as PublicKnownRuntimeEnvironment

const tunnelEnv = {
  id: 'env-tunnel',
  name: 'tunneled-box',
  connectionDependency: 'ssh-tunnel',
  sshAccess: { sshTargetId: 'ssh-box' }
} as unknown as PublicKnownRuntimeEnvironment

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
      settings: settings as never,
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
      aliasHostIds: [runtimeHostId],
      present: true
    })
    expect(fromSsh).toEqual(fromRuntime)

    // Plain SSH tunnels never merge with their SSH target.
    expect(resolveHostDisplayLabelIdentity(tunnelHostId, live)).toEqual({
      canonicalHostId: tunnelHostId,
      aliasHostIds: [],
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
      aliasHostIds: [],
      present: true
    })
    expect(hasHostDisplayLabelIdentityChanged(openedFromRuntime, afterLossFromRuntime)).toBe(true)

    const openedFromSsh = resolveHostDisplayLabelIdentity(sshHostId, withTwin)
    const afterLossFromSsh = resolveHostDisplayLabelIdentity(sshHostId, orphanOnly)
    expect(afterLossFromSsh).toEqual({
      canonicalHostId: sshHostId,
      aliasHostIds: [],
      present: false
    })
    expect(hasHostDisplayLabelIdentityChanged(openedFromSsh, afterLossFromSsh)).toBe(true)
  })

  it('preserves main fallbacks and descriptor deduplication when unrenamed and after reset', () => {
    const sshTargetLabels = new Map([['ssh-box', 'Lab']])
    useAppStore.setState({
      settings: { hostSettingOverrides: {} } as never,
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
      settings: { hostSettingOverrides: { [sshHostId]: { displayLabel: 'Custom Box' } } } as never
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
    const pairedWin = { id: 'win', name: 'Desk PC' } as unknown as PublicKnownRuntimeEnvironment
    const directUbuntu = {
      id: 'direct-ubuntu',
      name: 'Ubuntu Direct'
    } as unknown as PublicKnownRuntimeEnvironment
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
      settings: { hostSettingOverrides: { [winHostId]: { displayLabel: 'Work PC' } } } as never,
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
      settings: {
        hostSettingOverrides: {
          [winHostId]: { displayLabel: 'Work PC' },
          [relayedHostId]: { displayLabel: 'Linux Dev' }
        }
      } as never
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

  it('uses one folded identity across reads, editor seed, save, reset, unfold, and removal cleanup on a connected relay+direct WSL fold', async () => {
    const pairedWin = { id: 'win', name: 'Desk PC' } as unknown as PublicKnownRuntimeEnvironment
    const directUbuntu = {
      id: 'direct-ubuntu',
      name: 'Ubuntu Direct'
    } as unknown as PublicKnownRuntimeEnvironment
    const relayedId = 'relayed-wsl:win:Ubuntu'
    const relayedHostId = toRuntimeExecutionHostId(relayedId)
    const directHostId = toRuntimeExecutionHostId('direct-ubuntu')

    const verifiedStatus = (
      environmentId: string,
      installationId: string,
      runtimeId: string,
      transport: 'ready' | 'disconnected' = 'ready'
    ) =>
      runtimeEnvironmentStatusFromSnapshot({
        environmentId,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1,
        status: {
          runtimeId,
          capabilities: [],
          hostDescriptor: { installationId }
        } as unknown as RuntimeStatus,
        verification: 'verified',
        transport
      })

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

    const connectedStatuses = new Map([
      ['win', verifiedStatus('win', 'inst-win', 'rt-win')],
      ['direct-ubuntu', verifiedStatus('direct-ubuntu', 'inst-ubuntu', 'rt-1')]
    ])
    const relayOnlySettings = {
      hostSettingOverrides: {
        [relayedHostId]: { displayLabel: 'Work WSL', defaultWorktreeLocation: '/rel' }
      }
    }

    useAppStore.setState({
      settings: relayOnlySettings as never,
      runtimeEnvironments: [pairedWin, directUbuntu],
      runtimeStatusByEnvironmentId: connectedStatuses
    })
    const state = useAppStore.getState()

    // Confirm a real connected fold in the registry and identical identity from both IDs.
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [pairedWin, directUbuntu],
      runtimeStatusByEnvironmentId: connectedStatuses,
      hostLabelOverrides: getHostDisplayLabelOverrides(relayOnlySettings)
    })
    expect(registry.find((h) => h.id === relayedHostId)?.mergedIntoHostId).toBe(directHostId)
    expect(registry.find((h) => h.id === directHostId)?.aliasHostIds).toContain(relayedHostId)
    expect(registry.find((h) => h.id === directHostId)?.label).toBe('Work WSL')

    const fromDirect = resolveHostDisplayLabelIdentity(directHostId, state)
    const fromRelayed = resolveHostDisplayLabelIdentity(relayedHostId, state)
    expect(fromDirect).toEqual({
      canonicalHostId: directHostId,
      aliasHostIds: [relayedHostId],
      present: true
    })
    expect(fromRelayed).toEqual(fromDirect)

    // Reads and editor seed see the folded relay override; placeholder keeps direct default.
    expect(selectExecutionHostDisplayLabel(state, directHostId)).toBe('Work WSL')
    expect(selectExecutionHostDisplayLabelOverride(state, directHostId)).toBe('Work WSL')
    expect(resolveHostDisplayLabelOverride(relayOnlySettings, fromDirect)).toBe('Work WSL')
    expect(selectHostRenameDerivedLabel(state, directHostId)).toBe('Ubuntu Direct')

    // Save migrates to the direct key and clears the relayed displayLabel while preserving other prefs.
    const saved = applyResolvedHostRename(relayOnlySettings, fromDirect, '  Direct WSL  ')
    expect(saved.changed).toBe(true)
    expect(saved.nextOverrides).toEqual({
      [directHostId]: { displayLabel: 'Direct WSL' },
      [relayedHostId]: { defaultWorktreeLocation: '/rel' }
    })
    expect(
      applyResolvedHostRename(
        { hostSettingOverrides: saved.nextOverrides },
        fromDirect,
        'Direct WSL'
      ).changed
    ).toBe(false)

    // Reset clears both direct and relayed overrides so the relay name is never resurrected.
    const dualSettings = {
      hostSettingOverrides: {
        [directHostId]: { displayLabel: 'Direct WSL' },
        [relayedHostId]: { displayLabel: 'Work WSL', defaultWorktreeLocation: '/rel' }
      }
    }
    const reset = applyResolvedHostRename(dualSettings, fromDirect, '')
    expect(reset.changed).toBe(true)
    expect(reset.nextOverrides).toEqual({ [relayedHostId]: { defaultWorktreeLocation: '/rel' } })
    const registryAfterReset = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [pairedWin, directUbuntu],
      runtimeStatusByEnvironmentId: connectedStatuses,
      hostLabelOverrides: getHostDisplayLabelOverrides({
        hostSettingOverrides: reset.nextOverrides
      })
    })
    expect(registryAfterReset.find((h) => h.id === directHostId)?.label).toBe('Ubuntu Direct')

    // Mid-edit disconnect breaks the fold and is detected as an identity change.
    const disconnectedStatuses = new Map([
      ['win', verifiedStatus('win', 'inst-win', 'rt-win')],
      ['direct-ubuntu', verifiedStatus('direct-ubuntu', 'inst-ubuntu', 'rt-1', 'disconnected')]
    ])
    const unfoldedDirect = resolveHostDisplayLabelIdentity(directHostId, {
      ...state,
      runtimeStatusByEnvironmentId: disconnectedStatuses
    })
    expect(unfoldedDirect).toEqual({
      canonicalHostId: directHostId,
      aliasHostIds: [],
      present: true
    })
    expect(hasHostDisplayLabelIdentityChanged(fromDirect, unfoldedDirect)).toBe(true)

    // Removal cleanup on a folded direct pairing clears the folded relay displayLabel too.
    let writtenOnRemove: unknown = null
    const cleared = await clearRemovedHostDisplayLabel(
      {
        settings: relayOnlySettings,
        runtimeEnvironments: [pairedWin, directUbuntu],
        runtimeStatusByEnvironmentId: connectedStatuses,
        updateSettingsOrThrow: async (updates) => {
          writtenOnRemove = updates.hostSettingOverrides
        }
      },
      directHostId
    )
    expect(cleared).toBe(true)
    expect(writtenOnRemove).toEqual({ [relayedHostId]: { defaultWorktreeLocation: '/rel' } })
  })
})
