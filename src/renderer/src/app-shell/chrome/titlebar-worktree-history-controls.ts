import type { UISlice } from '@/store/slices/ui/ui-slice-contract'

/** Views that render the title-bar ← → buttons (Settings omits them; it uses swipe + shortcut). */
export function shouldShowWorktreeHistoryControls(activeView: UISlice['activeView']): boolean {
  return (
    activeView === 'terminal' ||
    activeView === 'tasks' ||
    activeView === 'automations' ||
    activeView === 'artifacts' ||
    activeView === 'skills'
  )
}

/** Back/forward act on the view behind (including Settings); not while Bot templates is open over it. */
export function canNavigateWorktreeHistory(
  state: Pick<UISlice, 'activeView' | 'activeModal'>
): boolean {
  return (
    state.activeModal !== 'bot-templates' &&
    (state.activeView === 'settings' || shouldShowWorktreeHistoryControls(state.activeView))
  )
}
