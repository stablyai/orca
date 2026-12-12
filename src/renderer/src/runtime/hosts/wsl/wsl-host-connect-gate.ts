import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

// Store-free on purpose: store slices read these gates, so importing the store here would cycle.

type WslHostsGateState = {
  settings: GlobalSettings | null
  /** Optional: some list builders run before the environments load. */
  runtimeEnvironments?: readonly Pick<PublicKnownRuntimeEnvironment, 'orcadDeployment'>[]
}

export type WslHostUnavailableReason = 'turned-off' | 'server-files-missing'

/**
 * Saved hosts serve their projects whatever the setting: it governs new work only, so
 * with it off a moved project stays reachable, as in serve-only.
 */
export function selectWslHostsServing(state: WslHostsGateState): boolean {
  return (
    isWslHostsSettingOn(state.settings) ||
    (state.runtimeEnvironments ?? []).some(isWslHostRuntimeEnvironment)
  )
}

/**
 * Whether saved hosts connect. Today a saved host keeps serving with the setting off; once the
 * bridge is offline (decision 4) off means off: no host connects, and bridge projects stay offline
 * with Move or Remove.
 */
export function selectWslHostsConnect(
  state: WslHostsGateState & { wslBridgeOffline?: boolean }
): boolean {
  return state.wslBridgeOffline ? isWslHostsSettingOn(state.settings) : selectWslHostsServing(state)
}

/** Why any WSL host cannot run now, whichever workspace or host row asks. */
export function selectWslHostEnvironmentUnavailableReason(
  state: WslHostsGateState & {
    wslHostServerFiles: 'unknown' | 'present' | 'missing'
    wslBridgeOffline?: boolean
  }
): WslHostUnavailableReason | null {
  if (state.wslHostServerFiles === 'missing') {
    return 'server-files-missing'
  }
  // A saved host keeps serving with the setting off (it governs new work only), as in serve-only;
  // with the bridge offline, off means no host connects.
  return selectWslHostsConnect(state) ? null : 'turned-off'
}
