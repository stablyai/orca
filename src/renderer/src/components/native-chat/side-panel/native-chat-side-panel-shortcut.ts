import { useEffect } from 'react'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { useAppStore } from '@/store'

export function useSidePanelToggleShortcut(
  active: boolean,
  available: boolean,
  toggle: () => void
): void {
  useEffect(() => {
    if (!active || !available) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || event.isComposing) {
        return
      }
      if (
        !keybindingMatchesAction(
          'chat.toggleSidePanel',
          event,
          platform,
          useAppStore.getState().keybindings
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      toggle()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [active, available, toggle])
}
