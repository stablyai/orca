import { useEffect } from 'react'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { focusFrontPane } from './front-pane-focus'

/** Terminals, chats and pages take the keyboard when their workspace shows, also after Settings or
 *  another page that covered it; an open editor does not. */
export function useWorkspaceSwitchFocus(): void {
  useEffect(() => {
    let frame = 0
    let previousWorktreeId = useAppStore.getState().activeWorktreeId
    let previousView = useAppStore.getState().activeView
    const focusFrontEditor = (): void => {
      const state = useAppStore.getState()
      const { activeWorktreeId } = state
      // After a switch, a late Markdown editor would take the keyboard from a row clicked meanwhile.
      const waitForContent = activeWorktreeId === previousWorktreeId
      previousWorktreeId = activeWorktreeId
      const leftSettings = waitForContent && previousView === 'settings'
      previousView = state.activeView
      if (!activeWorktreeId || !selectWorkspaceShown(state, activeWorktreeId)) {
        return
      }
      const tab = state.getActiveTab(activeWorktreeId)
      if (tab && isEditorTabContentType(tab.contentType)) {
        if (leftSettings && document.activeElement !== document.body) {
          // A rich Markdown editor also takes the keyboard from the rail button that closed Settings.
          state.requestFrontEditorFocus(activeWorktreeId, tab)
        } else {
          focusFrontPane(activeWorktreeId, null, { waitForContent })
        }
      }
    }
    const unsubscribe = subscribeAppStoreKeys(['activeWorktreeId', 'activeView'], () => {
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
