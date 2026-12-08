import type { AppState } from '@/store/types'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

type WslHostSlice = Pick<AppState, 'settings' | 'runtimeEnvironments' | 'wslHostStatuses'>

// Why: live, failed, or stopped statuses explain themselves; only a never-dialed or idle host needs this hint.
const NOT_DIALED_STATES = new Set(['idle', 'closed'])

/** The host's state when it is a saved WSL host and the setting is off; null otherwise. */
function switchOffWslHostState(
  state: WslHostSlice,
  environmentId: string | null | undefined
): { hostState: WslHostConnectionState | undefined } | null {
  if (!environmentId || isWslHostsSettingOn(state.settings)) {
    return null
  }
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  if (!environment || !isWslHostRuntimeEnvironment(environment)) {
    return null
  }
  return { hostState: state.wslHostStatuses[environment.id]?.state }
}

/** A saved WSL host not dialed while the setting is off: only the user's Connect connects it. */
export function selectWslHostAwaitingUserConnect(
  state: WslHostSlice,
  environmentId: string | null | undefined
): boolean {
  const host = switchOffWslHostState(state, environmentId)
  return host !== null && (!host.hostState || NOT_DIALED_STATES.has(host.hostState))
}

/** Setting off and not Ready: main may refuse this host's calls (connecting and failed too), so its panes wait for Ready. */
export function selectWslHostRefusingUntilReady(
  state: WslHostSlice,
  environmentId: string | null | undefined
): boolean {
  const host = switchOffWslHostState(state, environmentId)
  return host !== null && host.hostState !== 'ready'
}
