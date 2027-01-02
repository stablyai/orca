import { useLayoutEffect } from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'

/** Resolve at the time of the command: the stack can move under a stationary pointer. */
export function closeHoveredToast(repeat = false): boolean {
  const toast = document.querySelector(
    '[data-sonner-toast][data-visible="true"][data-removed="false"]:hover'
  )
  if (!toast) {
    return false
  }
  // Route through the same dismiss control as a click. Never close a tab behind a busy toast.
  if (!repeat && toast.getAttribute('data-dismissible') !== 'false') {
    toast
      .querySelector<HTMLButtonElement>(
        'button:is([data-close-button], [data-toast-dismiss]):enabled:not([data-disabled="true"])'
      )
      ?.click()
  }
  return true
}

export function useHoveredToastCloseShortcut(): void {
  useLayoutEffect(() => {
    const platform = getShortcutPlatform()
    const gestures = createKeyboardDoubleTapReader()
    const handleClose = (event: KeyboardEvent): void => {
      const gesture = gestures.readKeyDown(event)
      if (
        !(
          event.target instanceof Element && event.target.closest('[data-shortcut-recorder-active]')
        ) &&
        !event.defaultPrevented &&
        !event.isComposing &&
        keybindingMatchesAction(
          'tab.close',
          gesture ? { doubleTapModifier: gesture.modifier } : event,
          platform,
          useAppStore.getState().keybindings,
          {
            context: 'app'
          }
        ) &&
        closeHoveredToast(event.repeat)
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    addAppKeyListener('keydown', handleClose, { first: true })
    addAppKeyListener('keyup', gestures.readKeyUp)
    window.addEventListener('blur', gestures.reset)
    return () => {
      removeAppKeyListener('keydown', handleClose)
      removeAppKeyListener('keyup', gestures.readKeyUp)
      window.removeEventListener('blur', gestures.reset)
    }
  }, [])
}
