import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '../../store/index'

export function isSidebarListShortcutBlocked(floatingWorkspaceFocused: boolean): boolean {
  // Locally controlled dialogs do not set activeModal.
  return (
    useAppStore.getState().activeModal !== 'none' ||
    floatingWorkspaceFocused ||
    hasVisibleOverlay({ ignoreMatches: '[role="listbox"], [role="menu"]' })
  )
}
