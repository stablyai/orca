import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '../../store/index'
import { resolveSidebarHostCycle } from '../../components/sidebar/worktree-list/controls/sidebar-host-cycle'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

export function createSidebarHostCycleHandler(
  floatingWorkspaceFocused: boolean,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): () => boolean {
  return () => {
    if (
      useAppStore.getState().activeModal !== 'none' ||
      floatingWorkspaceFocused ||
      hasVisibleOverlay({ ignoreMatches: '[role="listbox"], [role="menu"]' })
    ) {
      return false
    }
    const cycle = resolveSidebarHostCycle()
    return cycle ? claim('sidebar.hosts.cycle', cycle) : false
  }
}
