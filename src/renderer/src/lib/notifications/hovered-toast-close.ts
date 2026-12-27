import { useLayoutEffect } from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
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
        'button[data-close-button]:enabled:not([data-disabled="true"])'
      )
      ?.click()
  }
  return true
}

export function useHoveredToastCloseShortcut(): void {
  useLayoutEffect(() => {
    const platform = getShortcutPlatform()
    const handleClose = (event: KeyboardEvent): void => {
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        keybindingMatchesAction('tab.close', event, platform, useAppStore.getState().keybindings, {
          context: 'app'
        }) &&
        closeHoveredToast(event.repeat)
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    addAppKeyListener('keydown', handleClose, { first: true })
    return () => removeAppKeyListener('keydown', handleClose)
  }, [])
}
