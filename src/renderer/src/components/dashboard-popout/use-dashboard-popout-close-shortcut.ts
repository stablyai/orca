import { useEffect } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { useAppStore } from '@/store'
import { terminalDialogIsOpen } from './snapshot/useDashboardSnapshot'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'

/** The pop-out has no Window menu or tab routing, so its close-tab chord closes the window. */
export function useDashboardPopoutCloseShortcut(): void {
  useEffect(() => {
    const platform = getShortcutPlatform()
    const { readKeyDown, readKeyUp, reset } = createKeyboardDoubleTapReader()
    const onKeyDown = (event: KeyboardEvent): void => {
      const detected = readKeyDown(event)
      // An open dialog owns this chord even before focus moves into it; a held chord must not close the window behind a just-closed dialog.
      if (
        event.defaultPrevented ||
        event.repeat ||
        textInputOwnsComposition(event) ||
        !keybindingMatchesAction(
          'tab.close',
          detected ? { doubleTapModifier: detected.modifier } : event,
          platform,
          useAppStore.getState().keybindings
        ) ||
        terminalDialogIsOpen()
      ) {
        return
      }
      event.preventDefault()
      window.close()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', readKeyUp)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', readKeyUp)
      window.removeEventListener('blur', reset)
    }
  }, [])
}
