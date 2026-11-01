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
    handleAnnotationTraySendOpenChange: (open: boolean) => void
  },
  /** Absent while the page is hidden or its surface leaves chords to another owner. */
  shortcuts?: { workspaceId: string; chromeShortcutScope: BrowserChromeShortcutScope }
): void {
  const chromeShortcutScope = shortcuts?.chromeShortcutScope ?? 'inactive'
  const workspaceId = shortcuts?.workspaceId
  const prompt = send.browserAnnotationsPrompt
  const openTraySend = send.handleAnnotationTraySendOpenChange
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
        openTraySend(true)
        return 'opened'
      }),
    [browserTabId, chromeShortcutScope, openTraySend, prompt, workspaceId]
  )
}
