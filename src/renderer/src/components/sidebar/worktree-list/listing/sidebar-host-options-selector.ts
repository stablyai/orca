import { selectWslHostsServing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  type SidebarHostOption,
  buildSidebarHostOptions,
  sidebarHostSemantics
} from '../controls/sidebar-host-options'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'

export function createSidebarHostOptionsSelector() {
  let prev: Parameters<typeof buildSidebarHostOptions>[0] | undefined
  let result: SidebarHostOption[] = []
  return (
    state: AppState,
    statuses: RuntimeStatuses,
    repos: readonly Repo[],
    settings: AppState['settings'],
    hostLabelOverrides: Parameters<typeof buildSidebarHostOptions>[0]['hostLabelOverrides']
  ): SidebarHostOption[] => {
    const wslHostsEnabled = selectWslHostsServing(state)
    const wslHostServerFilesMissing = state.wslHostServerFiles === 'missing'
    const ephemeralVmHosts = selectEphemeralVmHostLifecycles(state)
    if (
      prev &&
      prev.repos === repos &&
      prev.sshTargetLabels === state.sshTargetLabels &&
      prev.sshConnectionStates === state.sshConnectionStates &&
      prev.settings === settings &&
      prev.runtimeStatusByEnvironmentId === statuses &&
      prev.runtimeEnvironments === state.runtimeEnvironments &&
      prev.hostLabelOverrides === hostLabelOverrides &&
      prev.wslHostStatuses === state.wslHostStatuses &&
      prev.wslHostsEnabled === wslHostsEnabled &&
      prev.wslHostServerFilesMissing === wslHostServerFilesMissing &&
      prev.ephemeralVmHosts === ephemeralVmHosts
    ) {
      return result
    }
    prev = {
      repos,
      sshTargetLabels: state.sshTargetLabels,
      sshConnectionStates: state.sshConnectionStates,
      settings,
      runtimeEnvironments: state.runtimeEnvironments,
      runtimeStatusByEnvironmentId: statuses,
      hostLabelOverrides,
      wslHostStatuses: state.wslHostStatuses,
      wslHostsEnabled,
      wslHostServerFilesMissing,
      ephemeralVmHosts
    }
    const next = buildSidebarHostOptions(prev)
    if (!persistedUIValuesEqual(result.map(sidebarHostSemantics), next.map(sidebarHostSemantics))) {
      result = next
    }
    return result
  }
}
