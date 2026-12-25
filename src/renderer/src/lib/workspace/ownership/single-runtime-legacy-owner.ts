import { getPairedWebClientEnvironmentId } from '../../../app-shell/platform/paired-web-client-host'

export type SingleRuntimeLegacyOwnerState = {
  settings?: { activeRuntimeEnvironmentId?: string | null } | null
  runtimeEnvironments?: readonly { id: string }[]
}

export function getSingleFocusedRuntimeEnvironmentId(
  state: SingleRuntimeLegacyOwnerState
): string | null {
  const webHost = getPairedWebClientEnvironmentId(state)
  if (webHost) {
    return webHost
  }
  const focused = state.settings?.activeRuntimeEnvironmentId?.trim()
  if (!focused) {
    return null
  }
  const saved = state.runtimeEnvironments
  return !saved || (saved.length === 1 && saved[0]?.id.trim() === focused) ? focused : null
}
