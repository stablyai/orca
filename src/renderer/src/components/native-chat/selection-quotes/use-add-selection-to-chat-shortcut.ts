// The Add to chat offer's shortcut, through the app keyboard router: ahead of the chat's typing
// redirect, which would type a bare letter.
import { useEffect, type RefObject } from 'react'
import { useAppStore } from '@/store/index'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../../shared/keybindings/modifier-double-tap-detector'

/** While the offer shows, the shortcut presses `button`, so it takes the offer as a click does. */
export function useAddSelectionToChatShortcut(
  offering: boolean,
  button: RefObject<HTMLButtonElement | null>
): void {
  useEffect(() => {
    if (!offering) {
      return
    }
    const platform = getShortcutPlatform()
    // A window blur closes the offer, which drops this detector with it.
    const doubleTapDetector = new ModifierDoubleTapDetector()
    const detectDoubleTap = (event: KeyboardEvent) =>
      doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type: event.type === 'keyup' ? 'keyUp' : 'keyDown',
          code: event.code,
          key: event.key,
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          isAutoRepeat: event.repeat
        }),
        Date.now()
      )
    const onKeyDown = (event: KeyboardEvent): void => {
      const detected = detectDoubleTap(event)
      const target = button.current
      if (
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        // The default is a bare letter, which a text field types.
        isEditableTarget(event.target) ||
        // A selection scrolled out of view hides the offer, and its shortcut with it.
        !target?.checkVisibility({ visibilityProperty: true }) ||
        !keybindingMatchesAction(
          'chat.addSelectionToChat',
          detected ? { doubleTapModifier: detected.modifier } : event,
          platform,
          useAppStore.getState().keybindings
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        target.click()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', detectDoubleTap)
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', detectDoubleTap)
    }
  }, [offering, button])
}
