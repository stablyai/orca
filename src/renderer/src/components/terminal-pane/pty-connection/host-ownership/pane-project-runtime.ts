import type { AppState } from '@/store/types'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  getCachedWindowsTerminalCapabilities,
  hasCachedWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function bindPaneProjectRuntime(
  session: ConnectPanePtySession,
  initialState: AppState
): void {
  session.localWindowsTerminalCapabilities = hasCachedWindowsTerminalCapabilities()
    ? getCachedWindowsTerminalCapabilities()
    : null
  session.projectRuntime =
    !session.tab?.forceHostRuntime &&
    session.runtimeEnvironmentId === null &&
    (!session.ownerContext.selectedHost || session.ownerContext.projectRuntimeTarget)
      ? getLocalProjectExecutionRuntimeContext(
          initialState,
          session.deps.worktreeId,
          undefined,
          {
            wslAvailable: session.localWindowsTerminalCapabilities?.wslAvailable,
            availableWslDistros: session.localWindowsTerminalCapabilities?.wslDistros ?? null
          },
          session.ownerContext.projectRuntimeTarget
        )
      : undefined
}
