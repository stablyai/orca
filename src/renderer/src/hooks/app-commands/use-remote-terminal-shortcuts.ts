import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { openRemoteTerminal } from '@/lib/remote-terminal/open-remote-terminal'
import { shortcutPlatform } from '../../app-shell/chrome/app-window-chrome'
import { findRemoteTerminalForInput } from '../../../../shared/keybindings/remote-terminal-actions'
import type { KeybindingInput, KeybindingOverrides } from '../../../../shared/keybindings/types'

/** Runs each paired server's New Terminal chord ahead of every other key owner, so it fires
 * from a terminal, an editor or a chat prompt alike; these chords are only ever user-chosen. */
export function useRemoteTerminalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || event.isComposing) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('[data-shortcut-recorder-active]') !== null
      ) {
        return
      }
      const { runtimeEnvironments, keybindings } = useAppStore.getState()
      if (runtimeEnvironments.length === 0) {
        return
      }
      const environmentId = findRemoteTerminalForInput(
        runtimeEnvironments,
        event,
        shortcutPlatform,
        keybindings
      )
      if (!environmentId || isModalBackdropShown()) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      void openRemoteTerminal(environmentId)
    }
    addAppKeyListener('keydown', onKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])
}

/** Double-tap chords exist only as the global owner's synthetic input, so it hands them here. */
export function runRemoteTerminalDoubleTap(
  input: KeybindingInput & { preventDefault: () => void },
  keybindings: KeybindingOverrides
): boolean {
  if (input.doubleTapModifier === undefined || isModalBackdropShown()) {
    return false
  }
  const environmentId = findRemoteTerminalForInput(
    useAppStore.getState().runtimeEnvironments,
    input,
    shortcutPlatform,
    keybindings
  )
  if (!environmentId) {
    return false
  }
  input.preventDefault()
  void openRemoteTerminal(environmentId)
  return true
}
