import { useEffect, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'

/** The Settings search shortcut focuses and selects the page's search field. */
export function useSettingsFindShortcut(
  keybindings: KeybindingOverrides | undefined,
  searchInputRef: RefObject<HTMLInputElement | null>
): void {
  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return
      }
      if (!keybindingMatchesAction('settings.search', event, getShortcutPlatform(), keybindings)) {
        return
      }
      const input = searchInputRef.current
      if (!input) {
        return
      }
      event.preventDefault()
      input.focus()
      input.select()
    }

    document.addEventListener('keydown', handleFindShortcut)
    return () => document.removeEventListener('keydown', handleFindShortcut)
  }, [keybindings, searchInputRef])
}
