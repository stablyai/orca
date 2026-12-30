import { useEffect, type RefObject } from 'react'
import { shouldAllowComposerEnterSubmitTarget } from '@/lib/workspace/creation/new-workspace-enter-guard'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

/** Creates from the composer's own fields on the screen submit chord. */
export function useComposerSubmitShortcut({
  composerRef,
  createBlocked,
  handleCreate,
  nestedDialogOpen
}: {
  composerRef: RefObject<HTMLDivElement | null>
  createBlocked: boolean
  handleCreate: () => void
  nestedDialogOpen: boolean
}): void {
  // A start page the user left stays mounted, and the body would count as its field.
  const shown = useAppStateViewActive()
  useEffect(() => {
    if (nestedDialogOpen || !shown) {
      // Nested dialogs own input; never submit the underlying composer through this capture handler.
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Creation uses the screen submit chord, outside configurable app commands.
      if (
        event.defaultPrevented ||
        event.repeat ||
        !isScreenSubmitShortcut(event) ||
        !(event.target instanceof HTMLElement) ||
        !shouldAllowComposerEnterSubmitTarget(event.target, composerRef.current) ||
        // The start page's chat box sends by itself.
        event.target.closest('[data-native-chat-prompt-editor]') ||
        createBlocked ||
        composerRef.current?.hasAttribute('data-sparse-preset-editing')
      ) {
        return
      }
      event.preventDefault()
      handleCreate()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [composerRef, createBlocked, handleCreate, nestedDialogOpen, shown])
}
