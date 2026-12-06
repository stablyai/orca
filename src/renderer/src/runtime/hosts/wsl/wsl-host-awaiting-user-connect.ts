import type { AppState } from '@/store/types'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

// Why: live, failed, or stopped statuses explain themselves; only a never-dialed or idle host needs this hint.
const NOT_DIALED_STATES = new Set(['idle', 'closed'])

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
