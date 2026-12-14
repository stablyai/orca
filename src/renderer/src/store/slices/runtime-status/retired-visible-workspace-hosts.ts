// The sidebar's saved host filter must not outlive a removed host: a stale id reads as a filter in
// force, and a machine paired again (under a new id) would have its hosts hidden by it.
import { workspaceHostScopeForVisibleHosts } from '../../../../../shared/workspace-view/workspace-host-visibility'
import { isRemovedRuntimeHostId } from '../../host-catalog/removed-runtime-host-rows'
import type { AppState } from '../../types'

type HostFilterState = Pick<AppState, 'visibleWorkspaceHostIds' | 'workspaceHostScope'>

/** The host filter without retired hosts (a retired machine's relayed WSL hosts included); null
 *  when it names none of them. A filter left with no host falls back to All hosts, never to none. */
export function hostFilterWithoutRetiredHosts(
  // Partial: a store built from fewer slices (a test's) holds no host filter.
  state: Partial<HostFilterState>,
  retiredEnvironmentIds: ReadonlySet<string>
): HostFilterState | null {
  if (state.workspaceHostScope === undefined) {
    return null
  }
  const visible = state.visibleWorkspaceHostIds ?? null
  const scopeRetired = isRemovedRuntimeHostId(state.workspaceHostScope, retiredEnvironmentIds)
  const kept = visible?.filter((id) => !isRemovedRuntimeHostId(id, retiredEnvironmentIds)) ?? null
  if (kept?.length === visible?.length && !scopeRetired) {
    return null
  }
  const visibleWorkspaceHostIds = kept && kept.length > 0 ? kept : null
  return {
    visibleWorkspaceHostIds,
    workspaceHostScope: workspaceHostScopeForVisibleHosts(
      visibleWorkspaceHostIds,
      scopeRetired ? 'all' : state.workspaceHostScope
    )
  }
}
