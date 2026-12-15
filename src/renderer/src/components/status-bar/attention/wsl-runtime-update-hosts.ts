import type { AppState } from '@/store/types'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE,
  ORCAD_UPDATE_WSL_MOVE_RUNNING_CODE
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

type WslRuntimeUpdateState = Pick<
  AppState,
  'runtimeEnvironments' | 'wslHostStatuses' | 'wslHostServerFiles'
>

/**
 * WSL hosts whose server holds back an update this Orca can still apply, matching the rows
 * WSL hosts settings offers Update on. A newer Orca's host refuses Update, and a host started
 * by SSH needs a restart instead, and a running move clears on its own, so none counts.
 */
export function pendingWslRuntimeUpdateHostIds(
  state: WslRuntimeUpdateState,
  available: boolean
): string[] {
  // Unavailable rows hide their deferral in settings, so the pill would point at nothing.
  if (!available || state.wslHostServerFiles === 'missing') {
    return []
  }
  return state.runtimeEnvironments
    .filter((host) => {
      const code = state.wslHostStatuses[host.id]?.deferredUpdate?.code
      return (
        isWslHostRuntimeEnvironment(host) &&
        code !== undefined &&
        code !== ORCAD_NOT_WSL_HOST_LAUNCH_DEFERRAL_CODE &&
        code !== ORCAD_HOST_NEWER_DEFERRAL_CODE &&
        code !== ORCAD_UPDATE_WSL_MOVE_RUNNING_CODE
      )
    })
    .map((host) => host.id)
}
