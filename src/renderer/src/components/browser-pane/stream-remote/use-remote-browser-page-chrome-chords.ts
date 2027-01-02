import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { translate } from '@/i18n/i18n'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { browserChromeShortcutOwnsEvent } from '../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import { isEditableKeyboardTarget } from '../host-guest/input/browser-keyboard'
import { copyBrowserUrlToClipboard } from '../host-guest/input/use-browser-page-webview-shortcuts'
import {
  REMOTE_BROWSER_FIND_UNAVAILABLE_NOTICE_ID,
  type RemoteBrowserPaneNotice
} from './remote-browser-page-input-model'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

const FIND_UNAVAILABLE_NOTICE_MS = 4000

/** CDP keystrokes cannot drive browser UI; intercept chrome chords in capture before the screencast forwards them. */
export function useRemoteBrowserPageChromeChords({
  chromeShortcutScope,
  workspaceId,
  pageUrl,
  runRemoteNavigation,
  openFind,
  setPaneNotice
}: {
  chromeShortcutScope: BrowserChromeShortcutScope
  workspaceId: string
  pageUrl?: string | null
  runRemoteNavigation: (
    method: 'browser.reload' | 'browser.back' | 'browser.forward',
    url?: string,
    ignoreCache?: boolean
  ) => Promise<void> | void
  /** Null on hosts that cannot search their pages. */
  openFind: (() => void) | null
  setPaneNotice: Dispatch<SetStateAction<RemoteBrowserPaneNotice | null>>
}): void {
  const keybindings = useAppStoreKey('keybindings')
  const findNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    // Every split’s selected tab isActive; only shortcut scope identifies the focused pane.
    if (chromeShortcutScope === 'inactive') {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!browserChromeShortcutOwnsEvent(chromeShortcutScope, event, workspaceId)) {
        return
      }
      const historyMethod = keybindingMatchesAction(
        'browser.back',
        event,
        shortcutPlatform,
        keybindings
      )
        ? 'browser.back'
        : keybindingMatchesAction('browser.forward', event, shortcutPlatform, keybindings)
          ? 'browser.forward'
          : null
      if (historyMethod !== null) {
        event.preventDefault()
        event.stopImmediatePropagation()
        // Why: remote panes have no local webview, so history goes through runtime RPC.
        void runRemoteNavigation(historyMethod)
        return
      }
      // Why: Cmd+F should open find even from the address bar (Chrome/Safari do), but reload must
      // not fire while the user is typing a URL.
      if (keybindingMatchesAction('browser.find', event, shortcutPlatform, keybindings)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (openFind) {
          openFind()
          return
        }
        // Decoded frames have no searchable DOM; rank this notice below stream failures and deduplicate OS key repeats by ID.
        setPaneNotice((current) =>
          current?.id === REMOTE_BROWSER_FIND_UNAVAILABLE_NOTICE_ID
            ? current
            : {
                id: REMOTE_BROWSER_FIND_UNAVAILABLE_NOTICE_ID,
                kind: 'consequence',
                text: translate(
                  'browser.remote.findUnavailable',
                  'Find in page is not available while this page streams from the remote host.'
                )
              }
        )
        if (findNoticeTimerRef.current !== null) {
          clearTimeout(findNoticeTimerRef.current)
        }
        findNoticeTimerRef.current = setTimeout(() => {
          findNoticeTimerRef.current = null
          // Only retract our own notice; anything raised since then owns the slot.
          setPaneNotice((current) =>
            current?.id === REMOTE_BROWSER_FIND_UNAVAILABLE_NOTICE_ID ? null : current
          )
        }, FIND_UNAVAILABLE_NOTICE_MS)
        return
      }
      if (keybindingMatchesAction('browser.copyLink', event, shortcutPlatform, keybindings)) {
        if (isEditableKeyboardTarget(event.target)) {
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        copyBrowserUrlToClipboard(pageUrl)
        return
      }
      const isHardReload = keybindingMatchesAction(
        'browser.hardReload',
        event,
        shortcutPlatform,
        keybindings
      )
      const isReload = keybindingMatchesAction(
        'browser.reload',
        event,
        shortcutPlatform,
        keybindings
      )
      if (!isHardReload && !isReload) {
        return
      }
      if (isEditableKeyboardTarget(event.target)) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      void runRemoteNavigation('browser.reload', undefined, isHardReload)
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => {
      removeAppKeyListener('keydown', handleKeyDown)
      if (findNoticeTimerRef.current !== null) {
        clearTimeout(findNoticeTimerRef.current)
        findNoticeTimerRef.current = null
      }
    }
  }, [
    chromeShortcutScope,
    keybindings,
    openFind,
    pageUrl,
    runRemoteNavigation,
    setPaneNotice,
    workspaceId
  ])
}
