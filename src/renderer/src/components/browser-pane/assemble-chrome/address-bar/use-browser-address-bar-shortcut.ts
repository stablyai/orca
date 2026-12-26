import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { useEffect, useEffectEvent } from 'react'
import { translate } from '@/i18n/i18n'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'
import { toDisplayUrl } from '../../describe-page/browser-page-url-display'
import { getLiveBrowserUrl } from '@/lib/browser/navigation/live-browser-url-registry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'
import { BROWSER_KEYBOARD_PROXY_SELECTOR } from '@/lib/text-input/focus/editable-target'
import { isEditableKeyboardTarget } from '../../host-guest/input/browser-keyboard'
import { browserChromeShortcutOwnsEvent } from '../../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'

type CopyPageUrlTab = Pick<BrowserPage, 'id' | 'url' | 'loading' | 'loadError'>

export async function copyBrowserPageUrl(
  tab: CopyPageUrlTab,
  flashFeedback: (label: string) => void
): Promise<string | null> {
  // A new navigation can retain the previous page's recovery error until it commits.
  const url = toDisplayUrl(
    tab.loading ? tab.url : (tab.loadError?.validatedUrl ?? getLiveBrowserUrl(tab.id) ?? tab.url)
  )
  if (!url || !(await copyLinkText(url))) {
    return null
  }
  flashFeedback(translate('components.native-chat.webhookSetup.copiedReceipt', '✓ URL copied'))
  return url
}

export function useBrowserAddressBarShortcut({
  browserTab,
  flashFeedback,
  isActive,
  workspaceId,
  chromeShortcutScope,
  focusAddressBarNow
}: {
  browserTab: CopyPageUrlTab
  flashFeedback: (label: string) => void
  isActive: boolean
  workspaceId: string
  chromeShortcutScope: BrowserChromeShortcutScope
  focusAddressBarNow: () => unknown
}): void {
  const browserTabId = browserTab.id
  const keybindings = useAppStoreKey('keybindings')

  const copyPageUrl = useEffectEvent(() => copyBrowserPageUrl(browserTab, flashFeedback))

  useEffect(() => {
    if (!isActive) {
      return
    }
    return window.api.ui.onCopyBrowserPageUrl(({ browserPageId }) => {
      if (browserPageId === browserTabId) {
        void copyPageUrl()
      }
    })
  }, [browserTabId, isActive])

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
      const focus = keybindingMatchesAction(
        'browser.focusAddressBar',
        event,
        shortcutPlatform,
        keybindings
      )
      if (!focus) {
        if (
          !keybindingMatchesAction('browser.copyPageUrl', event, shortcutPlatform, keybindings) ||
          textInputOwnsComposition(event)
        ) {
          return
        }
        const target = event.target
        if (
          (shortcutProducesText(event, shortcutPlatform) ||
            keybindingMatchesInput('Mod+C', event, shortcutPlatform)) &&
          (isEditableKeyboardTarget(target) ||
            (target instanceof Element && target.matches(BROWSER_KEYBOARD_PROXY_SELECTOR)))
        ) {
          return
        }
      }
      if (!browserChromeShortcutOwnsEvent(chromeShortcutScope, event, workspaceId)) {
        return
      }
      event.preventDefault()
      // All panes listen on window capture; stopPropagation alone leaves sibling listeners active.
      event.stopImmediatePropagation()
      if (focus) {
        focusAddressBarNow()
      } else if (!event.repeat) {
        void copyPageUrl()
      }
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [chromeShortcutScope, focusAddressBarNow, keybindings, workspaceId])
}
