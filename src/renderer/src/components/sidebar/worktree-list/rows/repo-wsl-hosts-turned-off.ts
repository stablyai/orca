import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'

const LIVE_STATES = new Set(['connecting', 'ready', 'reconnecting'])

/**
 * A project on a saved WSL host whose host is not live while the setting is off: off means no
 * automatic connect, so its header would otherwise sit empty with no explanation.
 */
export function selectRepoOnTurnedOffWslHost(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments' | 'wslHostStatuses'>,
  repo: Pick<Repo, 'executionHostId' | 'connectionId'>
): boolean {
  if (state.settings?.experimentalWslHosts === true) {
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
  const liveState = state.wslHostStatuses[environment.id]?.state
  return !liveState || !LIVE_STATES.has(liveState)
}
