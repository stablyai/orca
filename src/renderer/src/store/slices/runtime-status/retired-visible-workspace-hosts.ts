// The sidebar's saved host filter must not outlive a removed host: a stale id reads as a filter in
// force, and a machine paired again (under a new id) would have its hosts hidden by it.
import { workspaceHostScopeForVisibleHosts } from '../../../../../shared/workspace-view/workspace-host-visibility'
import { isRemovedRuntimeHostId } from '../../host-catalog/removed-runtime-host-rows'
import type { AppState } from '../../types'
import type { VisibleWorkspaceHostIds } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  botsHostFilterAfterPrune,
  readBotsMenuListsHost,
  type BotsMenuListsHost
} from './retired-bots-host-filter'

/** A saved host list without removed hosts; undefined when it names none. Left with no host, it
 *  falls back to all hosts (null), never to none. */
export function visibleHostIdsWithoutRemoved(
  visible: VisibleWorkspaceHostIds,
  removedEnvironmentIds: ReadonlySet<string>
): VisibleWorkspaceHostIds | undefined {
  const kept = visible?.filter((id) => !isRemovedRuntimeHostId(id, removedEnvironmentIds))
  if (!visible || kept?.length === visible.length) {
    return undefined
  }
  return kept && kept.length > 0 ? kept : null
}

/** The Agents and Bots views' saved host filters, pruned the same way through their own setters
 *  (which persist them). A pruned Bots filter naming no host its menu lists falls back to All hosts;
 *  Agents keeps Local, a real choice there. */
export function pruneAgentsAndBotsHostFilters(
  state: Partial<
    Pick<
      AppState,
      | 'agentsVisibleHostIds'
      | 'setAgentsVisibleHostIds'
      | 'botsVisibleHostIds'
      | 'setBotsVisibleHostIds'
    >
  >,
  removedEnvironmentIds: ReadonlySet<string>,
  // Read only when the Bots filter changed.
  botsMenuListsHost: () => BotsMenuListsHost
): void {
  const agents = visibleHostIdsWithoutRemoved(
    state.agentsVisibleHostIds ?? null,
    removedEnvironmentIds
  )
  if (agents !== undefined) {
    state.setAgentsVisibleHostIds?.(agents)
  }
  const bots = visibleHostIdsWithoutRemoved(state.botsVisibleHostIds ?? null, removedEnvironmentIds)
  if (bots !== undefined) {
    state.setBotsVisibleHostIds?.(botsHostFilterAfterPrune(bots, botsMenuListsHost()))
  }
}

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
  const kept = visibleHostIdsWithoutRemoved(visible, retiredEnvironmentIds)
  if (kept === undefined && !scopeRetired) {
    return null
  }
  const visibleWorkspaceHostIds = kept === undefined ? visible : kept
  return {
    visibleWorkspaceHostIds,
    workspaceHostScope: workspaceHostScopeForVisibleHosts(
      visibleWorkspaceHostIds,
      scopeRetired ? 'all' : state.workspaceHostScope
    )
  }
}

/** Every saved host filter (Sidebar, Agents, Bots) without the removed hosts. Removed only: a host
 *  re-paired under its id is still listed, and its entries still mean it. */
export function pruneRemovedHostFilters(
  get: () => Partial<HostFilterState & Pick<AppState, 'runtimeEnvironments'>> &
    Parameters<typeof pruneAgentsAndBotsHostFilters>[0],
  set: (patch: HostFilterState) => void,
  removedEnvironmentIds: readonly string[]
): void {
  const removed = new Set(removedEnvironmentIds)
  const hostFilter = hostFilterWithoutRetiredHosts(get(), removed)
  if (hostFilter) {
    set(hostFilter)
  }
  pruneAgentsAndBotsHostFilters(get(), removed, () =>
    readBotsMenuListsHost(get().runtimeEnvironments ?? [])
  )
}
