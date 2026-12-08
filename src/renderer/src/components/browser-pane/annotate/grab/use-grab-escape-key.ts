import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isEditableKeyboardTarget } from '../../host-guest/input/browser-keyboard'
import { interceptAnnotateEscape } from '../palette/annotate-escape-interceptor'
import { keyEventBelongsToOtherAnnotatePage } from '../palette/annotate-esc-ownership'

/** Cancels an active grab session on renderer Esc unless an editable target or open overlay owns it. */
export function useGrabEscapeKey(
  browserPageId: string,
  active: boolean,
  onCancel: () => void
): void {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && active) {
        if (
          e.isComposing ||
          e.keyCode === 229 ||
          keyEventBelongsToOtherAnnotatePage(e.target, browserPageId)
        ) {
          return
        }
        const element =
          e.target && typeof e.target === 'object' && 'closest' in e.target
            ? (e.target as { closest: (selector: string) => unknown })
            : null
        if (
          isEditableKeyboardTarget(e.target) ||
          element?.closest(
            '[data-slot="select-trigger"], [data-slot="select-content"], [data-slot="annotation-edit"], [data-slot="dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="popover-content"], [data-slot="browser-annotation-tray"]'
          )
        ) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        if (interceptAnnotateEscape(browserPageId)) {
          return
        }
        onCancel()
      }
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [active, browserPageId, onCancel])
}
