import { useEffect } from 'react'
import { listHiddenByRailPage } from '@/components/app-rail/app-rail-navigation'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { NAVIGATE_WORKTREE_EVENT } from './worktree-navigation-event'

/** A focused browser guest cannot reach the sidebar's key listener, so main forwards the chord. */
export function useForwardedWorktreeNavigation(
  activeModal: string,
  markDirectScrollInput: () => void,
  navigateWorktree: (direction: 'up' | 'down', isRepeat: boolean) => void
): void {
  useEffect(() => {
    const handle = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: unknown = event.detail
      const direction =
        typeof detail === 'object' && detail !== null && 'direction' in detail
          ? detail.direction
          : undefined
      if (direction !== 'up' && direction !== 'down') {
        return
      }
      if (activeModal !== 'none' || listHiddenByRailPage() || hasVisibleOverlay()) {
        return
      }
      markDirectScrollInput()
      navigateWorktree(direction, false)
    }
    window.addEventListener(NAVIGATE_WORKTREE_EVENT, handle)
    return () => window.removeEventListener(NAVIGATE_WORKTREE_EVENT, handle)
  }, [activeModal, markDirectScrollInput, navigateWorktree])
}
