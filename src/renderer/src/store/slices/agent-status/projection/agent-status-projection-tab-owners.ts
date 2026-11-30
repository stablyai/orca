import type { AppState } from '../../../types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  getTerminalTab,
  getTerminalTabOwnerWorktreeId
} from '../../../terminals/ownership/terminal-tab-owner-index'

/** Tab ids repeat across workspaces; a skipped unchanged bucket may still own one, as a full resync finds. */
export function resolveRepeatedTabOwners(
  tabsByWorktree: AppState['tabsByWorktree'],
  nextTabOwners: Map<string, string | null>,
  nextTabs: Map<string, TerminalTab | null>
): void {
  for (const tabId of nextTabOwners.keys()) {
    const owner = getTerminalTabOwnerWorktreeId(tabsByWorktree, tabId)
    nextTabOwners.set(tabId, owner)
    nextTabs.set(tabId, owner === null ? null : (getTerminalTab(tabsByWorktree, tabId) ?? null))
  }
}
