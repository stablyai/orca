import { useEffect, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { shouldAllowComposerEnterSubmitTarget } from '@/lib/workspace/creation/new-workspace-enter-guard'

type ComposerSubmitShortcutInput = {
  nestedDialogOpen: boolean
  composerRef: RefObject<HTMLDivElement | null>
  createDisabled: boolean
  onCreate: () => void
}

/**
 * Creation uses the screen submit chord, outside configurable app commands.
 * Nested dialogs own input; never submit the underlying composer through this capture handler.
 */
export function useComposerSubmitShortcut({
  nestedDialogOpen,
  composerRef,
  createDisabled,
  onCreate
}: ComposerSubmitShortcutInput): void {
  useEffect(() => {
    if (nestedDialogOpen) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isScreenSubmitShortcut(event) ||
        !(event.target instanceof HTMLElement) ||
        !shouldAllowComposerEnterSubmitTarget(event.target, composerRef.current) ||
        createDisabled ||
        composerRef.current?.hasAttribute('data-sparse-preset-editing')
      ) {
        return
      }
      event.preventDefault()
      void onCreate()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [composerRef, createDisabled, nestedDialogOpen, onCreate])
}
