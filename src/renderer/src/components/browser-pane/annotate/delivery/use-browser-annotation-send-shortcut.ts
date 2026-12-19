import { useEffect } from 'react'
import { registerBrowserAnnotationSendShortcut } from '@/lib/browser-annotation-send-shortcut'
import { browserChromeShortcutOwnsEvent } from '../../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'

/** Lets the send-notes shortcut open this page's annotation menu when the page owns the chord. */
export function useBrowserAnnotationSendShortcut(
  browserTabId: string,
  send: {
    /** Empty when no annotation can be sent right now. */
    browserAnnotationsPrompt: string
    handleAnnotationBannerSendOpenChange: (open: boolean) => void
    handleAnnotationTraySendOpenChange: (open: boolean) => void
  },
  paletteActive: boolean,
  /** Absent while the page is hidden or its surface leaves chords to another owner. */
  shortcuts?: { workspaceId: string; chromeShortcutScope: BrowserChromeShortcutScope }
): void {
  const chromeShortcutScope = shortcuts?.chromeShortcutScope ?? 'inactive'
  const workspaceId = shortcuts?.workspaceId
  const prompt = send.browserAnnotationsPrompt
  const openSend = paletteActive
    ? send.handleAnnotationBannerSendOpenChange
    : send.handleAnnotationTraySendOpenChange
  useEffect(
    () =>
      registerBrowserAnnotationSendShortcut((request) => {
        if (chromeShortcutScope === 'inactive') {
          return null
        }
        if (
          request.browserPageId
            ? request.browserPageId !== browserTabId
            : !browserChromeShortcutOwnsEvent(
                chromeShortcutScope,
                { target: request.target },
                workspaceId ?? ''
              )
        ) {
          return null
        }
        if (!prompt) {
          return 'empty'
        }
        openSend(true)
        return 'opened'
      }),
    [browserTabId, chromeShortcutScope, openSend, prompt, workspaceId]
  )
}
