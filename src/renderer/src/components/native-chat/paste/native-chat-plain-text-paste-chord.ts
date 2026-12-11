import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { keybindingMatchesInput } from '../../../../../shared/keybindings/matching'
import type { KeybindingInput } from '../../../../../shared/keybindings/types'

type PlainTextPasteChordEvent = KeybindingInput & {
  defaultPrevented: boolean
  target: EventTarget | null
  preventDefault: () => void
}

/** macOS sends Cmd+Shift+V to a Paste and Match Style menu item Orca's Edit menu lacks; Chromium
 * handles Ctrl+Shift+V itself, and a browser tab has its own menu item (#64102). */
export function pasteNativeChatPlainTextOnMacChord(
  event: PlainTextPasteChordEvent,
  pastesIntoTarget: (target: EventTarget | null) => boolean = () => true
): void {
  if (
    event.defaultPrevented ||
    !event.metaKey ||
    !event.shiftKey ||
    getShortcutPlatform() !== 'darwin' ||
    !keybindingMatchesInput('Mod+Shift+V', event, 'darwin') ||
    isWebClientLocation() ||
    !pastesIntoTarget(event.target)
  ) {
    return
  }
  event.preventDefault()
  window.api.ui.performNativePaste({ mode: 'paste-and-match-style' })
}
