import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  canonicalExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import {
  expandEquivalentExecutionHostIds,
  type MergedExecutionHost
} from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { isExecutionHostHidden } from '../../../../../shared/execution-host/hidden-remote-hosts'
import { readHiddenExecutionHostIdSet } from '@/runtime/hosts/hidden/read-hidden-remote-hosts'

export function buildComposerHosts(
  state: Pick<
    AppState,
    'repos' | 'settings' | 'sshTargetLabels' | 'sshConnectionStates' | 'runtimeEnvironments'
  >,
  runtimeStatusByEnvironmentId: RuntimeStatuses
): ExecutionHostRegistryEntry[] {
  const hiddenHostIds = readHiddenExecutionHostIdSet(state)
  return buildExecutionHostRegistry({
    repos: state.repos,
    settings: state.settings,
    hostSource: 'configured-only',
    sshTargetLabels: state.sshTargetLabels,
    sshConnectionStates: state.sshConnectionStates,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    hostLabelOverrides: getHostDisplayLabelOverrides(state.settings)
  }).filter((host) => !isExecutionHostHidden(host.id, hiddenHostIds))
}

export function resolveComposerHostScope(
  {
    workspaceHostScope: scope,
    visibleWorkspaceHostIds: visible
  }: Pick<AppState, 'workspaceHostScope' | 'visibleWorkspaceHostIds'>,
  getHosts: () => readonly MergedExecutionHost[]
): ExecutionHostScope {
  if (scope === 'all' || !visible || visible.includes(scope)) {
    return scope
  }

  // A saved filter can name the same machine by a different SSH, server or WSL route.
  const ids = expandEquivalentExecutionHostIds(getHosts(), [
    canonicalExecutionHostId(scope) ?? scope
  ])
  return visible.some((id) => ids.includes(canonicalExecutionHostId(id) ?? id)) ? scope : 'all'
}
