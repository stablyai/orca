// Starts the room's new thread through the app keyboard router: only from inside the room,
// never a portaled layer or a key an IME owns.
import { useEffect, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../shared/keybindings/text-input-shortcut-policy'

export function useBotGroupNewThreadShortcut(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onNewThread: () => void
): void {
  const newThread = useLatestHandler(onNewThread)
  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      const node = root.current
      const target = event.target
      if (
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        !node ||
        !(target instanceof Node) ||
        !node.contains(target)
      ) {
        return
      }
      const keybindings = useAppStore.getState().keybindings
      if (!keybindingMatchesAction('botGroup.newThread', event, platform, keybindings)) {
        return
      }
      // AltGr and Option chords that type a character stay with the composer.
      if (
        textInputOwnsComposition(event) ||
        (shortcutProducesText(event, platform) && isEditableTarget(target))
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        newThread()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, newThread, root])
}
