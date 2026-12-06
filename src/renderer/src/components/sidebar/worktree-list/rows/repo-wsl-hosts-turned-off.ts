import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'

// Why: live, failed, or stopped statuses explain themselves; only a never-dialed or idle host needs this hint.
const NOT_DIALED_STATES = new Set(['idle', 'closed'])

/**
 * A project on a saved WSL host that wasn't dialed while the setting is off: off means no connect at
 * launch, so its header would otherwise sit empty with no explanation.
 */
export function selectRepoOnTurnedOffWslHost(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments' | 'wslHostStatuses'>,
  repo: Pick<Repo, 'executionHostId' | 'connectionId'>
): boolean {
  if (isWslHostsSettingOn(state.settings)) {
    return false
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind !== 'runtime') {
    return false
  }
  const environment = state.runtimeEnvironments.find((entry) => entry.id === host.environmentId)
  if (!environment || !isWslHostRuntimeEnvironment(environment)) {
    return false
  }
  const hostState = state.wslHostStatuses[environment.id]?.state
  return !hostState || NOT_DIALED_STATES.has(hostState)
}
