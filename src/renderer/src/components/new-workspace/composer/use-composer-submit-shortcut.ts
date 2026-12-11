// The composer dialog's screen-submit chord, kept out of NewWorkspaceComposerModal so it stays
// within its size budget.
import { useEffect } from 'react'
import type React from 'react'
import { shouldAllowComposerEnterSubmitTarget } from '@/lib/workspace/creation/new-workspace-enter-guard'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

export function useComposerSubmitShortcut({
  active,
  nestedDialogOpen,
  composerRef,
  disabled,
  onSubmit
}: {
  active: boolean
  nestedDialogOpen: boolean
  composerRef: React.RefObject<HTMLElement | null>
  disabled: boolean
  onSubmit: () => void
}): void {
  useEffect(() => {
    if (!active || nestedDialogOpen) {
      // Nested dialogs own input; never submit the underlying composer through this capture handler.
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Creation uses the screen submit chord, outside configurable app commands.
      if (
        !isScreenSubmitShortcut(event) ||
        !(event.target instanceof HTMLElement) ||
        !shouldAllowComposerEnterSubmitTarget(event.target, composerRef.current) ||
        disabled ||
        composerRef.current?.hasAttribute('data-sparse-preset-editing')
      ) {
        return
      }
      event.preventDefault()
      onSubmit()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [active, composerRef, disabled, onSubmit, nestedDialogOpen])
}
