import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getFrontOpenDialog } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'

/** The tab close chord closes the image preview in front, through `close`, before the workspace
 *  router sees it. Returns the ref for the preview's DialogContent. */
export function useImagePreviewCloseShortcut(
  close: () => void,
  open = true,
  busy = false,
  { closeOnEscape = false }: { closeOnEscape?: boolean } = {}
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  const onClose = useEffectEvent(close)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (event: KeyboardEvent): void => {
      const isEscape = closeOnEscape && event.key === 'Escape'
      if (
        event.defaultPrevented ||
        (!isEscape &&
          (event.isComposing ||
            !keybindingMatchesAction(
              'tab.close',
              event,
              shortcutPlatform,
              useAppStore.getState().keybindings,
              { context: 'app' }
            )))
      ) {
        return
      }
      const dialog = ref.current
      // Why: only the shown front dialog claims the key. Under another dialog the workspace's modal
      // gate drops it; a hidden pane's preview leaves it to the visible workspace.
      if (!dialog?.checkVisibility() || getFrontOpenDialog() !== dialog) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!busy && !event.repeat && !(isEscape && isImeOwnedKeyboardEvent(event))) {
        onClose()
      }
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [busy, closeOnEscape, open])
  return ref
}
