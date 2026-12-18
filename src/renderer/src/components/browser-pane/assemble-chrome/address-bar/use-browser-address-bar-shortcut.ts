import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { browserChromeShortcutOwnsEvent } from '../../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'

/** The focus-address-bar chord while Orca's chrome has the keyboard. */
export function useBrowserAddressBarShortcut({
  workspaceId,
  chromeShortcutScope,
  focusAddressBarNow
}: {
  workspaceId: string
  chromeShortcutScope: BrowserChromeShortcutScope
  focusAddressBarNow: () => unknown
}): void {
  const keybindings = useAppStoreKey('keybindings')

  // Guest-focused chords arrive through IPC; capture ahead of global listeners handles chrome-focused chords.
  useEffect(() => {
    if (chromeShortcutScope === 'inactive') {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest('[data-shortcut-recorder-active]') !== null)
      ) {
        return
      }
      if (
        !keybindingMatchesAction('browser.focusAddressBar', event, shortcutPlatform, keybindings)
      ) {
        return
      }
      if (!browserChromeShortcutOwnsEvent(chromeShortcutScope, event, workspaceId)) {
        return
      }
      event.preventDefault()
      // All panes listen on window capture; stopPropagation alone leaves sibling listeners active.
      event.stopImmediatePropagation()
      focusAddressBarNow()
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [chromeShortcutScope, focusAddressBarNow, keybindings, workspaceId])
}
