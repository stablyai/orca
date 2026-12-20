import { useEffect } from 'react'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { appStoreActions } from '../../store/actions'
import { useAppStore } from '../../store/index'

/** Main forwards the chord while a browser guest holds focus; the renderer owns the tab-group layout. */
export function useGuestTabGroupMaximizeShortcut(): void {
  useEffect(
    () =>
      window.api.ui.onToggleTabGroupMaximize?.(({ worktreeId, browserWorkspaceId }) => {
        if (isModalBackdropShown()) {
          return
        }
        const store = useAppStore.getState()
        const targetWorktreeId = worktreeId ?? store.activeWorktreeId
        if (!targetWorktreeId) {
          return
        }
        let targetGroupId: string | undefined
        if (browserWorkspaceId) {
          targetGroupId = store.unifiedTabsByWorktree[targetWorktreeId]?.find(
            (tab) => tab.contentType === 'browser' && tab.entityId === browserWorkspaceId
          )?.groupId
          if (!targetGroupId) {
            return
          }
        }
        appStoreActions.toggleTabGroupMaximize(targetWorktreeId, targetGroupId)
      }),
    []
  )
}
