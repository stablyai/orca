import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { browserChromeShortcutOwnsEvent } from '../../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { requestBrowserFindFocus } from './browser-find-focus-request'

export function useBrowserPageFindShortcuts({
  browserTabId,
  workspaceId,
  isActive,
  chromeShortcutScope,
  setFindOpen
}: {
  browserTabId: string
  workspaceId: string
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
  setFindOpen: Dispatch<SetStateAction<boolean>>
}): () => void {
  const keybindings = useAppStoreKey('keybindings')
  // setFindOpen(true) is a no-op on an open bar, so every entry point also refocuses it.
  const openFind = useCallback(() => {
    setFindOpen(true)
    requestBrowserFindFocus(browserTabId)
  }, [browserTabId, setFindOpen])

  // Allow Cmd/Ctrl+F from chrome, including the address bar, unlike bare grab shortcuts.
  useEffect(() => {
    if (chromeShortcutScope === 'inactive') {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!keybindingMatchesAction('browser.find', e, shortcutPlatform, keybindings)) {
        return
      }
      if (!browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId)) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      openFind()
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [chromeShortcutScope, keybindings, openFind, workspaceId])

  // Main forwards chords from the separately focused guest back to this pane.
  useEffect(() => {
    if (!isActive) {
      return
    }
    return window.api.ui.onFindInBrowserPage(
      { browserPageId: browserTabId, browserWorkspaceId: workspaceId },
      openFind
    )
  }, [browserTabId, isActive, openFind, workspaceId])

  useEffect(() => {
    if (!isActive) {
      setFindOpen(false)
    }
  }, [isActive, setFindOpen])

  return openFind
}
