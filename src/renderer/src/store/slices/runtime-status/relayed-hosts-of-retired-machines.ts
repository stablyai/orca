// A paired machine's own WSL hosts reach this window only through it: when it is removed they retire
// with it, wherever this window still knows them from (its listing, a status, a project).
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isRelayedThroughAny } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { readRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../types'

// Partial: a store built from fewer slices (a test's) holds no projects to retire.
type KnownHostsState = Pick<AppState, 'runtimeStatusByEnvironmentId'> &
  Partial<Pick<AppState, 'repos' | 'projectGroups' | 'folderWorkspaces'>>

/** The environment ids of every WSL host relayed through one of `retiredMachineIds`. */
export function relayedHostsOfRetiredMachines(
  state: KnownHostsState,
  retiredMachineIds: readonly string[]
): string[] {
  if (retiredMachineIds.length === 0) {
    return []
  }
  const machines = new Set(retiredMachineIds)
  const found = new Set<string>()
  const consider = (environmentId: string | undefined): void => {
    if (environmentId && isRelayedThroughAny(environmentId, machines)) {
      found.add(environmentId)
    }
  }
  const considerHost = (hostId: string | null | undefined): void => {
    const parsed = parseExecutionHostId(hostId)
    consider(parsed?.kind === 'runtime' ? parsed.environmentId : undefined)
  }
  readRelayedWslHosts().forEach((view) => consider(view.environmentId))
  for (const environmentId of state.runtimeStatusByEnvironmentId.keys()) {
    consider(environmentId)
  }
  state.repos?.forEach((repo) => considerHost(getRepoExecutionHostId(repo)))
  state.projectGroups?.forEach((group) => considerHost(group.executionHostId))
  selectFolderWorkspaces(state)?.forEach((folder) => considerHost(folder.executionHostId))
  return [...found]
}
