import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'

export function useEditorFileTabRenameFocus({
  fileId,
  worktreeId,
  tabRootRef
}: {
  fileId: string
  worktreeId: string
  tabRootRef: RefObject<HTMLDivElement | null>
}): {
  cancelPendingRestore: () => void
  restoreEditorFocus: () => void
} {
  const restoreFocusFrameRef = useRef<number | null>(null)
  const cancelPendingRestore = useCallback(() => {
    if (restoreFocusFrameRef.current !== null) {
      cancelAnimationFrame(restoreFocusFrameRef.current)
      restoreFocusFrameRef.current = null
    }
  }, [])
  const restoreEditorFocus = useCallback(() => {
    cancelPendingRestore()
    restoreFocusFrameRef.current = requestAnimationFrame(() => {
      restoreFocusFrameRef.current = null
      const active = document.activeElement
      const target = tabRootRef.current
      const state = useAppStore.getState()
      const activeTab = state.getActiveTab(worktreeId)
      if (
        (active !== null && active !== document.body) ||
        !target?.isConnected ||
        target.getClientRects().length === 0 ||
        state.activeWorktreeId !== worktreeId ||
        activeTab?.contentType !== 'editor' ||
        activeTab.entityId !== fileId ||
        document.querySelector('[data-tab-rename-input="true"]')
      ) {
        return
      }
      focusFrontPane(worktreeId)
    })
  }, [cancelPendingRestore, fileId, tabRootRef, worktreeId])

  useEffect(() => cancelPendingRestore, [cancelPendingRestore])

  return { cancelPendingRestore, restoreEditorFocus }
}
