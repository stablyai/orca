import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'

// Why: live, failed, or stopped statuses explain themselves; only a never-dialed or idle host needs this hint.
const NOT_DIALED_STATES = new Set(['idle', 'closed'])

type RepoHostState = Pick<AppState, 'runtimeEnvironments'>
type RepoHostRef = Pick<Repo, 'executionHostId' | 'connectionId'>

/** The saved WSL host a project runs on; null for local, SSH and other runtime projects. */
export function selectRepoWslHostEnvironmentId(
  state: RepoHostState,
  repo: RepoHostRef
): string | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind !== 'runtime') {
    return null
  }
  const environment = state.runtimeEnvironments.find((entry) => entry.id === host.environmentId)
  return environment && isWslHostRuntimeEnvironment(environment) ? environment.id : null
}

/** The distro of the project's WSL host when main confirmed it stopped, whatever the setting. */
export function selectRepoStoppedWslHostDistro(
  state: RepoHostState & Pick<AppState, 'wslHostStatuses'>,
  repo: RepoHostRef
): string | null {
  return selectStoppedWslDistro(state, selectRepoWslHostEnvironmentId(state, repo))
}

/**
 * A project on a saved WSL host that wasn't dialed while the setting is off: off means no connect at
 * launch, so its header would otherwise sit empty with no explanation.
 */
export function selectRepoOnTurnedOffWslHost(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments' | 'wslHostStatuses'>,
  repo: RepoHostRef
): boolean {
  return selectWslHostAwaitingUserConnect(state, selectRepoWslHostEnvironmentId(state, repo))
}

/** A saved WSL host not dialed while the setting is off: only the user's Connect connects it. */
export function selectWslHostAwaitingUserConnect(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments' | 'wslHostStatuses'>,
  environmentId: string | null | undefined
): boolean {
  if (!environmentId || isWslHostsSettingOn(state.settings)) {
    return false
  }
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  if (!environment || !isWslHostRuntimeEnvironment(environment)) {
    return false
  }
  const hostState = state.wslHostStatuses[environment.id]?.state
  return !hostState || NOT_DIALED_STATES.has(hostState)
}
