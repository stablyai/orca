import { useEffect } from 'react'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { focusFrontPane } from './front-pane-focus'

/** Terminals, chats and pages take the keyboard when their workspace shows; an open editor does not. */
export function useWorkspaceSwitchFocus(): void {
  useEffect(() => {
    let frame = 0
    const focusFrontEditor = (): void => {
      const state = useAppStore.getState()
      const { activeWorktreeId } = state
      if (!activeWorktreeId || !selectWorkspaceShown(state, activeWorktreeId)) {
        return
      }
      const tab = state.getActiveTab(activeWorktreeId)
      if (tab && isEditorTabContentType(tab.contentType)) {
        focusFrontPane(activeWorktreeId)
      }
    }
    const unsubscribe = subscribeAppStoreKeys(['activeWorktreeId'], () => {
      cancelAnimationFrame(frame)
      // The editor that is being hidden loses focus only when the next frame is drawn.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(focusFrontEditor)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
    }
  }, [])
}
