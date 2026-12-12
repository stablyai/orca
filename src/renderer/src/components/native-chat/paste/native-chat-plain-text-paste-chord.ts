import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { keybindingMatchesInput } from '../../../../../shared/keybindings/matching'
import type { KeybindingInput } from '../../../../../shared/keybindings/types'

type PlainTextPasteChordEvent = KeybindingInput & {
  defaultPrevented: boolean
  preventDefault: () => void
}

/** Blink maps Ctrl+Shift+V to Paste and Match Style only off macOS, so on macOS nothing owns
 * Cmd+Shift+V; the web client has no native plain-text paste (#64102). */
export function pasteNativeChatPlainTextOnMacChord(event: PlainTextPasteChordEvent): void {
  if (
    event.defaultPrevented ||
    !keybindingMatchesInput('Mod+Shift+V', event, 'darwin') ||
    getShortcutPlatform() !== 'darwin' ||
    isWebClientLocation()
  ) {
    return
  }
  event.preventDefault()
  window.api.ui.performNativePaste({ mode: 'paste-and-match-style' })
}
