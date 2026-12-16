import { appStoreActions } from '@/store/actions'
import type { MergedExecutionHost } from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import { visibleHostIdsForSwitchChoice, type SidebarHostSwitchChoice } from './sidebar-host-switch'

/** One entry point for the sidebar host switch, so a shortcut can apply the same choice. */
export function applySidebarHostSwitchChoice(
  hosts: readonly MergedExecutionHost[],
  choice: SidebarHostSwitchChoice
): void {
  appStoreActions.setVisibleWorkspaceHostIds(visibleHostIdsForSwitchChoice(hosts, choice))
}
