import { useSyncExternalStore } from 'react'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedWslDirectCopies } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { selectWslHostsServing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  buildSidebarHostOptions,
  sidebarHostSemantics,
  type SidebarHostOption
} from '../controls/sidebar-host-options'

type RelayedSnapshot = ReadonlyMap<string, RelayedWslHostView>

export function createSidebarHostOptionsSelector() {
  let prev: Parameters<typeof buildSidebarHostOptions>[0] | undefined
  let prevRelayed: RelayedSnapshot | undefined
  let result: SidebarHostOption[] = []
  return (
    state: AppState,
    statuses: RuntimeStatuses,
    repos: readonly Repo[],
    settings: AppState['settings'],
    hostLabelOverrides: Parameters<typeof buildSidebarHostOptions>[0]['hostLabelOverrides'],
    relayedWslSnapshot: RelayedSnapshot
  ): SidebarHostOption[] => {
    const wslHostsEnabled = selectWslHostsServing(state)
    const wslHostServerFilesMissing = state.wslHostServerFiles === 'missing'
    const ephemeralVmHosts = selectEphemeralVmHostLifecycles(state)
    if (
      prev &&
      prevRelayed === relayedWslSnapshot &&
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
    prevRelayed = relayedWslSnapshot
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

export function createRelayedWslDirectCopiesSelector() {
  let prevSnapshot: RelayedSnapshot | undefined
  let prevEnvironments: AppState['runtimeEnvironments'] | undefined
  let prevStatuses: RuntimeStatuses | undefined
  let result: ReadonlyMap<string, string> = new Map()
  return (
    snapshot: RelayedSnapshot,
    environments: AppState['runtimeEnvironments'],
    statuses: RuntimeStatuses
  ): ReadonlyMap<string, string> => {
    if (
      prevSnapshot === snapshot &&
      prevEnvironments === environments &&
      prevStatuses === statuses
    ) {
      return result
    }
    prevSnapshot = snapshot
    prevEnvironments = environments
    prevStatuses = statuses
    const next = relayedWslDirectCopies([...snapshot.values()], environments, statuses)
    if (next.size === 0 && result.size === 0) {
      return result
    }
    if (
      next.size === result.size &&
      [...next.entries()].every(([key, value]) => result.get(key) === value)
    ) {
      return result
    }
    result = next
    return result
  }
}

export function useRelayedWslDirectCopies(
  selector: ReturnType<typeof createRelayedWslDirectCopiesSelector>
) {
  const relayedWslSnapshot = useSyncExternalStore(subscribeRelayedWslHosts, relayedWslHostsSnapshot)
  const directCopies = useAppStoreWithHostStatuses((state, statuses) =>
    selector(relayedWslSnapshot, state.runtimeEnvironments, statuses)
  )
  return { relayedWslSnapshot, directCopies }
}
