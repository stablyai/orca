import { isUnsavedDraftDialogOpen } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { isModalShownAboveDefaultLayer } from '@/lib/overlay-interaction/visible-overlay'
import type { AppState } from '@/store/types'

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
  if (isModalShownAboveDefaultLayer() || isUnsavedDraftDialogOpen()) {
    return
  }
  if (state.activeView === 'terminal' && state.activeWorktreeId !== null) {
    state.openModal('quick-open')
  }
}
