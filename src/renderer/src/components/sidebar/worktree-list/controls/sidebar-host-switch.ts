import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  expandEquivalentExecutionHostIds,
  pickerExecutionHosts,
  type MergedExecutionHost
} from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import { getCheckedHostRows } from '../../../../../../shared/workspace-view/workspace-host-visibility'
import type { VisibleWorkspaceHostIds } from '../../../../../../shared/ui-chrome/ui-chrome-types'

export type SidebarHostSwitchChoice = ExecutionHostId | typeof ALL_EXECUTION_HOSTS_SCOPE

/** More rows than this stay in Workspace options › Hosts so the switch fits one line. */
const MAX_SIDEBAR_HOST_SWITCH_HOSTS = 3

/** The hosts the switch offers, one per machine; empty when it should not show. */
export function sidebarHostSwitchHosts<T extends MergedExecutionHost>(hosts: readonly T[]): T[] {
  const rows = pickerExecutionHosts(hosts)
  return rows.length > 1 && rows.length <= MAX_SIDEBAR_HOST_SWITCH_HOSTS ? rows : []
}

/** The pressed choice; null when the saved filter is a mix only the Hosts menu can show. */
export function sidebarHostSwitchValue(
  hosts: readonly MergedExecutionHost[],
  visibleHostIds: VisibleWorkspaceHostIds
): SidebarHostSwitchChoice | null {
  if (!visibleHostIds) {
    return ALL_EXECUTION_HOSTS_SCOPE
  }
  const rows = pickerExecutionHosts(hosts)
  const checked = getCheckedHostRows(rows, visibleHostIds)
  if (checked.length === rows.length && rows.length > 0) {
    return ALL_EXECUTION_HOSTS_SCOPE
  }
  return checked.length === 1 ? checked[0].id : null
}

/** The saved host filter a choice writes: null for all, else every id the chosen row stands for. */
export function visibleHostIdsForSwitchChoice(
  hosts: readonly MergedExecutionHost[],
  choice: SidebarHostSwitchChoice
): VisibleWorkspaceHostIds {
  if (choice === ALL_EXECUTION_HOSTS_SCOPE) {
    return null
  }
  return expandEquivalentExecutionHostIds(hosts, [choice])
}
