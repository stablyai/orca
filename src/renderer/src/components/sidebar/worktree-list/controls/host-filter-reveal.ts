import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { resolveVisibleWorkspaceHostIds } from '../../../../../../shared/workspace-view/workspace-host-visibility'

export function revealHostInHostFilter(
  state: Pick<
    AppState,
    'visibleWorkspaceHostIds' | 'workspaceHostScope' | 'setVisibleWorkspaceHostIds'
  >,
  hostId: ExecutionHostId
): void {
  const shown = resolveVisibleWorkspaceHostIds(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  if (shown && !shown.includes(hostId)) {
    state.setVisibleWorkspaceHostIds([...shown, hostId])
  }
}
