import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { wakeBrowserClientPage } from '../../host-guest/client-pages/browser-client-page-renderer-installation'
import {
  isBrowserClientPageDiscardPending,
  isBrowserClientPageFreed
} from '../../host-guest/client-pages/browser-client-page-freed-pages'
import { whenBrowserClientPageContainerShown } from '../../host-guest/client-pages/browser-client-page-paint-retention'
import { consumeBrowserPageDeferredNavigation } from '../../navigate/browser-page-deferred-navigation'
import type { BrowserGuestMetadata } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-metadata'
import type { ClientHostedBrowserPagePaneProps } from '../../describe-page/browser-page-types'

/** What the Reload control asked for while the pane has no guest. */
export type ClientHostedMissingGuestIntent = 'stop' | 'reload'

export const CLIENT_PAGE_UNSAVED_ELSEWHERE = 'browser_client_page_unsaved_elsewhere'

// A Reload retry is pending until the pane's next wake claims it, then owned by that wake until it settles.
type RetryState = 'idle' | 'pending' | 'waking'

/** A pane's attach failures, and the This-device page Memory Saver freed that comes back on view. */
export function useClientHostedPageAttachment(
  browserPageId: string,
  onUpdatePageState: ClientHostedBrowserPagePaneProps['onUpdatePageState'],
  loadFailureRef: RefObject<BrowserGuestMetadata['loadError']>
) {
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  // Bumped when a freed page is mounted again, so the pane attaches once more.
  const [remountRevision, setRemountRevision] = useState(0)
  const retryGuestRecoveryRef = useRef<() => void>(() => {})
  const stopWakeRef = useRef<() => void>(() => {})
  const retryRef = useRef<RetryState>('idle')
  const forceRelocateRef = useRef(false)
  const updatePageStateRef = useRef(onUpdatePageState)
  useLayoutEffect(() => {
    updatePageStateRef.current = onUpdatePageState
    retryGuestRecoveryRef.current = () => {
      onUpdatePageState(browserPageId, { loading: false })
      setAttachmentError('browser_client_page_guest_unavailable')
    }
  }, [browserPageId, onUpdatePageState])
  useEffect(() => () => stopWakeRef.current(), [])
  // The pane's successful attach ends any wait a lost guest left, so it can't report a stale failure.
  const setPaneAttachmentError = useCallback((error: string | null): void => {
    if (error === null) {
      stopWakeRef.current()
      retryRef.current = 'idle'
      forceRelocateRef.current = false
    }
    setAttachmentError(error)
  }, [])

  /** A missing page may be one Memory Saver freed: once the pane shows, main remakes it. */
  const wakeWhenShown = useCallback(
    (
      container: HTMLElement,
      pageHostGeneration: number,
      code: string,
      onUnavailable?: () => void
    ): (() => void) => {
      stopWakeRef.current()
      const ownsRetry = retryRef.current === 'pending'
      const force = forceRelocateRef.current
      forceRelocateRef.current = false
      const settleRetry = (): void => {
        if (ownsRetry && retryRef.current === 'waking') {
          retryRef.current = 'idle'
        }
      }
      if (code !== 'browser_client_page_renderer_visible_page_unavailable') {
        if (ownsRetry) {
          retryRef.current = 'idle'
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        setAttachmentError(code)
        return () => {}
      }
      if (ownsRetry) {
        retryRef.current = 'waking'
      }
      // The shown check can call back synchronously, so the wake's handle exists before it runs.
      let stopWake = (): void => {}
      const stopShown = whenBrowserClientPageContainerShown(container, () => {
        stopWake = wakeBrowserClientPage(
          { browserPageId, pageHostGeneration },
          () => {
            if (ownsRetry && retryRef.current === 'waking') {
              // Main remade this page and reopens it, so the failure this Reload answered is stale.
              loadFailureRef.current = null
              updatePageStateRef.current(browserPageId, { loading: true, loadError: null })
            }
            settleRetry()
            setRemountRevision((revision) => revision + 1)
          },
          (unsavedElsewhere) => {
            if (ownsRetry && retryRef.current === 'waking') {
              updatePageStateRef.current(browserPageId, { loading: false })
            }
            settleRetry()
            if (unsavedElsewhere) {
              setAttachmentError(CLIENT_PAGE_UNSAVED_ELSEWHERE)
            } else if (onUnavailable) {
              onUnavailable()
            } else {
              setAttachmentError(code)
            }
          },
          force
        )
      })
      stopWakeRef.current = () => {
        stopShown()
        stopWake()
        if (ownsRetry && retryRef.current === 'waking') {
          // A pane or generation change cancelled this Reload; nothing is left loading for it.
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        settleRetry()
      }
      return stopWakeRef.current
    },
    [browserPageId, loadFailureRef]
  )
  // A guest Memory Saver freed is not a failure: it comes back when the pane is next shown.
  const recoverLostGuest = useCallback(
    (container: HTMLElement, pageHostGeneration: number): void => {
      const freed = isBrowserClientPageFreed(browserPageId)
      if (!freed && !isBrowserClientPageDiscardPending(browserPageId)) {
        retryGuestRecoveryRef.current()
        return
      }
      wakeWhenShown(
        container,
        pageHostGeneration,
        'browser_client_page_renderer_visible_page_unavailable',
        freed ? undefined : () => retryGuestRecoveryRef.current()
      )
    },
    [browserPageId, wakeWhenShown]
  )
  // Why: main re-parks a page whose reopen failed without telling us; attaching again wakes it.
  const retryAttachment = useCallback(
    (intent: ClientHostedMissingGuestIntent): void => {
      if (intent === 'stop') {
        // Stop always drops a typed URL waiting for a guest, but cannot cancel main's remake.
        consumeBrowserPageDeferredNavigation(browserPageId)
        if (retryRef.current === 'idle') {
          updatePageStateRef.current(browserPageId, { loading: false })
        }
        return
      }
      if (retryRef.current !== 'idle') {
        // One retry owns the wake; a repeat Reload joins it.
        return
      }
      retryRef.current = 'pending'
      updatePageStateRef.current(browserPageId, { loading: true })
      setRemountRevision((revision) => revision + 1)
    },
    [browserPageId]
  )
  // The user chose to lose the other window's unsaved edits: the next wake moves the page here.
  const reopenHere = useCallback((): void => {
    if (retryRef.current !== 'idle') {
      return
    }
    forceRelocateRef.current = true
    retryRef.current = 'pending'
    updatePageStateRef.current(browserPageId, { loading: true })
    setRemountRevision((revision) => revision + 1)
  }, [browserPageId])
  return {
    attachmentError,
    setAttachmentError: setPaneAttachmentError,
    remountRevision,
    /** How Reload recovers this pane's guest; it attaches again only while the pane shows none. */
    reloadRecovery: {
      retryGuestRecoveryRef,
      onGuestMissing: attachmentError ? retryAttachment : undefined
    },
    standInRelocation: {
      unsavedElsewhere: attachmentError === CLIENT_PAGE_UNSAVED_ELSEWHERE,
      onReopenHere: reopenHere
    },
    wakeWhenShown,
    recoverLostGuest
  }
}
