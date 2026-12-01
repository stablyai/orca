import { resolveSidebarHostCycle } from '../../components/sidebar/worktree-list/controls/sidebar-host-cycle'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import { isSidebarListShortcutBlocked } from './sidebar-list-shortcut-guard'

export function createSidebarHostCycleHandler(
  floatingWorkspaceFocused: boolean,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): () => boolean {
  return () => {
    if (isSidebarListShortcutBlocked(floatingWorkspaceFocused)) {
      return false
    }
    const cycle = resolveSidebarHostCycle()
    return cycle ? claim('sidebar.hosts.cycle', cycle) : false
  }
}
