import type { KeyboardEvent } from 'react'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import { getShortcutPlatform } from './shortcut-platform'

/** Undo or redo as the platform's text fields spell it: Ctrl+Y is redo except on macOS. */
export function matchHistoryShortcut(event: KeyboardEvent<HTMLElement>): 'undo' | 'redo' | null {
  const platform = getShortcutPlatform()
  const matches = (binding: string): boolean => keybindingMatchesInput(binding, event, platform)
  if (matches('Mod+Z')) {
    return 'undo'
  }
  return matches('Mod+Shift+Z') || (platform !== 'darwin' && matches('Ctrl+Y')) ? 'redo' : null
}
