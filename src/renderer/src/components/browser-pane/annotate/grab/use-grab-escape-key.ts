import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isEditableKeyboardTarget } from '../../host-guest/input/browser-keyboard'
import { interceptAnnotateEscape } from '../palette/annotate-escape-interceptor'
import {
  eventTargetInAnnotateEscapeOverlay,
  keyEventBelongsToOtherAnnotatePage
} from '../palette/annotate-esc-ownership'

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
          e.defaultPrevented ||
          e.isComposing ||
          e.keyCode === 229 ||
          keyEventBelongsToOtherAnnotatePage(e.target, browserPageId)
        ) {
          return
        }
        if (isEditableKeyboardTarget(e.target) || eventTargetInAnnotateEscapeOverlay(e.target)) {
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
