import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getKeybindingContext } from '@/lib/app-commands/app-command-input'
import type { AppShortcutState } from './app-command-handlers'
import type { KeybindingContext } from '../../../../shared/keybindings/types'
import { resolveIndexShortcut } from '../../../../shared/keybindings/window-index-shortcuts'
import { jumpToBotIndexFromShortcut } from './workspace-shortcut-ipc-bridge'

type ShortcutState = Pick<AppShortcutState, 'keybindings' | 'terminalShortcutPolicy'>

export function routePairedWebBotShortcut(
  event: KeyboardEvent,
  state: ShortcutState,
  notify: (action: 'bot.selectByIndex', context: KeybindingContext, state: ShortcutState) => void
): boolean {
  if (
    !isPairedWebClientWindow() ||
    event.defaultPrevented ||
    event.isComposing ||
    event.getModifierState('AltGraph') ||
    (event.target instanceof Element && event.target.closest('[data-shortcut-recorder-active]'))
  ) {
    return false
  }
  const context = getKeybindingContext(event.target)
  const action = resolveIndexShortcut(event, shortcutPlatform, state.keybindings, {
    context,
    terminalShortcutPolicy: state.terminalShortcutPolicy
  })
  if (action?.type !== 'jumpToBotIndex') {
    return false
  }
  event.preventDefault()
  if (!event.repeat) {
    jumpToBotIndexFromShortcut(action.index)
    notify('bot.selectByIndex', context, state)
  }
  return true
}
