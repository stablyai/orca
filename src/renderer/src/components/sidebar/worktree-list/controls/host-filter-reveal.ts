import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { resolveVisibleWorkspaceHostIds } from '../../../../../../shared/workspace-view/workspace-host-visibility'

export function revealHostInHostFilter(
  state: Pick<
    AppState,
    | 'visibleWorkspaceHostIds'
    | 'workspaceHostScope'
    | 'setVisibleWorkspaceHostIds'
    | 'sidebarHostOverride'
    | 'setSidebarHostOverride'
  >,
  hostId: ExecutionHostId
): void {
  const override = state.sidebarHostOverride
  const shown =
    override === undefined
      ? resolveVisibleWorkspaceHostIds(state.visibleWorkspaceHostIds, state.workspaceHostScope)
      : override
  if (shown && !shown.includes(hostId)) {
    const setHosts =
      override === undefined ? state.setVisibleWorkspaceHostIds : state.setSidebarHostOverride
    setHosts([...shown, hostId])
  }
}
