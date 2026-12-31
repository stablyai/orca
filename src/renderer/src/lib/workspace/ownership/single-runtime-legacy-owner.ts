import { ephemeralSetupTerminalHost } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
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

/** Where a setup terminal runs: the computer it names, else the focused runtime. */
export function setupTerminalEnvironmentId(
  state: Parameters<typeof getSingleFocusedRuntimeEnvironmentId>[0],
  worktreeId: string
): string | null {
  const pinned = ephemeralSetupTerminalHost(worktreeId)
  return pinned === undefined ? getSingleFocusedRuntimeEnvironmentId(state) : pinned
}
