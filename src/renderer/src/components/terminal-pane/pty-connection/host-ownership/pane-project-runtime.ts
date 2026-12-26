import type { AppState } from '@/store/types'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import type { resolveTerminalPaneOwnerContext } from '../../host-state/terminal-pane-owner-context'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Undefined when the tab's own shell decides; host-qualified panes need an unambiguous target. */
export function resolvePaneProjectRuntime(
  state: AppState,
  worktreeId: string,
  owner: ReturnType<typeof resolveTerminalPaneOwnerContext>
): ProjectExecutionRuntimeResolution | undefined {
  return !owner.tab?.forceHostRuntime &&
    owner.runtimeEnvironmentId === null &&
    (!owner.selectedHost || owner.projectRuntimeTarget)
    ? getLocalProjectExecutionRuntimeContext(
        state,
        worktreeId,
        undefined,
        getCachedLocalProjectRuntimeWslContext(),
        owner.projectRuntimeTarget
      )
    : undefined
}

export type PaneProjectRuntime = {
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
}

type PaneProjectRuntimeSession = PaneProjectRuntime &
  Pick<ConnectPanePtySession, 'deps' | 'ownerContext'>

export function bindPaneProjectRuntime(
  session: PaneProjectRuntimeSession,
  initialState: AppState
): void {
  session.projectRuntime = resolvePaneProjectRuntime(
    initialState,
    session.deps.worktreeId,
    session.ownerContext
  )
}
