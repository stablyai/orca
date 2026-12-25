import type { AppState } from '@/store/types'
import { runtimeEnvironmentById } from '../runtime-environment-catalog-index'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

export const wslHostConnectKeys = ['settings', 'runtimeEnvironments', 'wslHostStatuses'] as const
type WslHostSlice = Pick<AppState, (typeof wslHostConnectKeys)[number]>

// Why: live, failed, or stopped statuses explain themselves; only a never-dialed or idle host needs this hint.
const NOT_DIALED_STATES = new Set(['idle', 'closed'])

// Only a saved WSL host with the switch off can refuse the pane until Ready.
export function selectWslHostRefusingUntilReady(
  state: WslHostSlice,
  environmentId: string | null | undefined
): boolean {
  if (!environmentId || isWslHostsSettingOn(state.settings)) {
    return false
  }
  const environment = runtimeEnvironmentById(state.runtimeEnvironments, environmentId)
  return (
    !!environment &&
    isWslHostRuntimeEnvironment(environment) &&
    state.wslHostStatuses[environmentId]?.state !== 'ready'
  )
}

export function selectWslHostWait(
  state: WslHostSlice,
  environmentId: string | null | undefined
): 'connect' | 'ready' | null {
  if (!environmentId || !selectWslHostRefusingUntilReady(state, environmentId)) {
    return null
  }
  const hostState = state.wslHostStatuses[environmentId]?.state
  return !hostState || NOT_DIALED_STATES.has(hostState) ? 'connect' : 'ready'
}

export function selectWslHostAwaitingUserConnect(
  state: WslHostSlice,
  environmentId: string | null | undefined
): boolean {
  return selectWslHostWait(state, environmentId) === 'connect'
}
