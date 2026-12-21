import { afterEach, describe, expect, it } from 'vitest'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import {
  applyResolvedHostRename,
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride
} from '../../../../../shared/execution-host/host-display-label-identity'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { clearRemovedHostDisplayLabel } from '@/components/sidebar/host-lifecycle/host-rename-remove'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from './execution-host-display-label'

afterEach(() => {
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const managedEnv = {
  id: 'env-managed',
  name: 'server-raw',
  orcadDeployment: { kind: 'ssh', sshTargetId: 'ssh-box' }
} as unknown as PublicKnownRuntimeEnvironment

const sshHostId = toSshExecutionHostId('ssh-box')
const runtimeHostId = toRuntimeExecutionHostId('env-managed')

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
    const sshTargetLabels = new Map([['ssh-box', 'ssh-box-default']])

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

  it('writes one SSH override and clears only the redundant runtime displayLabel on save and reset', () => {
    const sshTargetIds = new Set(['ssh-box'])
    const fromRuntime = resolveHostDisplayLabelIdentity(runtimeHostId, {
      runtimeEnvironments: [managedEnv],
      sshTargetIds
    })
    const fromSsh = resolveHostDisplayLabelIdentity(sshHostId, {
      runtimeEnvironments: [managedEnv],
      sshTargetIds
    })
    expect(fromRuntime).toEqual({
      canonicalHostId: sshHostId,
      legacyRuntimeHostIds: [runtimeHostId]
    })
    expect(fromSsh).toEqual(fromRuntime)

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

    // Orphan managed server (SSH target gone) keeps its runtime ID.
    const orphanIdentity = resolveHostDisplayLabelIdentity(runtimeHostId, {
      runtimeEnvironments: [managedEnv],
      sshTargetIds: new Set()
    })
    expect(orphanIdentity).toEqual({ canonicalHostId: runtimeHostId, legacyRuntimeHostIds: [] })
  })

  it('clears only the departed runtime displayLabel on permanent removal, preserving a surviving SSH twin', () => {
    let written: unknown = null
    clearRemovedHostDisplayLabel(
      {
        settings: {
          hostSettingOverrides: {
            [sshHostId]: { displayLabel: 'Keep SSH' },
            [runtimeHostId]: { displayLabel: 'Drop Runtime', defaultWorktreeLocation: '/srv' }
          }
        },
        updateSettings: (updates) => {
          written = updates.hostSettingOverrides
        }
      },
      runtimeHostId
    )
    expect(written).toEqual({
      [sshHostId]: { displayLabel: 'Keep SSH' },
      [runtimeHostId]: { defaultWorktreeLocation: '/srv' }
    })
  })

  it('propagates parent renames to relayed WSL hosts while letting an independent distro rename or folded direct copy win', () => {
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
      runtimeEnvironments: [pairedWin]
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

    // Independent rename on the relayed distro itself wins over the parent composite.
    useAppStore.setState({
      settings: {
        hostSettingOverrides: {
          [winHostId]: { displayLabel: 'Work PC' },
          [relayedHostId]: { displayLabel: 'Linux Dev' }
        }
      } as never
    })
    expect(selectExecutionHostDisplayLabel(useAppStore.getState(), relayedHostId)).toBe('Linux Dev')

    // Folded direct copy shares the direct pairing's display label across both IDs.
    const liveDirect = runtimeEnvironmentStatusFromSnapshot({
      environmentId: 'direct-ubuntu',
      pairingRevision: 0,
      sequence: 1,
      checkedAt: 1,
      status: {
        runtimeId: 'rt-1',
        hostDescriptor: { installationId: 'inst-ubuntu' }
      } as RuntimeStatus,
      verification: 'verified',
      transport: 'ready'
    })
    useAppStore.setState({
      settings: {
        hostSettingOverrides: { [directHostId]: { displayLabel: 'Direct Ubuntu Name' } }
      } as never,
      runtimeEnvironments: [pairedWin, directUbuntu],
      runtimeStatusByEnvironmentId: new Map([['direct-ubuntu', liveDirect]])
    })
    expect(selectExecutionHostDisplayLabel(useAppStore.getState(), relayedHostId)).toBe(
      'Direct Ubuntu Name'
    )
  })
})
