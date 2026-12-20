import { useEffect } from 'react'
import { useAppStore } from '../../store/index'

/** Main forwards the chord while a browser guest holds focus; the renderer owns the tab-group layout. */
export function useGuestTabGroupMaximizeShortcut(): void {
  useEffect(
    () =>
      window.api.ui.onToggleTabGroupMaximize?.(({ worktreeId }) => {
        const store = useAppStore.getState()
        const targetWorktreeId = worktreeId ?? store.activeWorktreeId
        if (targetWorktreeId) {
          store.toggleTabGroupMaximize(targetWorktreeId)
        }
      }),
    []
  )
}
