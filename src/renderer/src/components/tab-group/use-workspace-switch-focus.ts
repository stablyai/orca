import { useEffect } from 'react'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { frontEditorFocusRequest } from '@/store/slices/editor/focus/front-editor-focus-request'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

/** Terminals, chats and pages take the keyboard when their workspace shows; an editor has to be asked. */
export function useWorkspaceSwitchFocus(): void {
  useEffect(() => {
    let frame = 0
    const askFrontEditor = (): void => {
      const state = useAppStore.getState()
      if (
        state.activeWorktreeId &&
        document.activeElement === document.body &&
        selectWorkspaceShown(state, state.activeWorktreeId)
      ) {
        useAppStore.setState(frontEditorFocusRequest(state))
      }
    }
    const unsubscribe = subscribeAppStoreKeys(['activeWorktreeId'], () => {
      cancelAnimationFrame(frame)
      // The editor that is being hidden loses focus only when the next frame is drawn.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(askFrontEditor)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
    }
  }, [])
}
