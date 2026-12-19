import type { AppState } from '../../store/types'

export function toggleQuickOpenFromShortcut(
  state: Pick<
    AppState,
    'activeModal' | 'activeView' | 'activeWorktreeId' | 'openModal' | 'closeModal'
  >
): void {
  if (state.activeModal === 'quick-open') {
    state.closeModal()
    return
  }
  if (state.activeView === 'terminal' && state.activeWorktreeId !== null) {
    state.openModal('quick-open')
  }
}
