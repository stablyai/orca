import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { applyBrowserPopoutIntent } from './apply-browser-popout-intent'
import { releaseMainWindowGuest } from './browser-page-popout-control'
import { buildBrowserPopoutSnapshot } from './browser-popout-snapshot'

function publishSnapshot(pageId: string): void {
  const api = window.api.browserPopout
  const snapshot = buildBrowserPopoutSnapshot(useAppStore.getState(), pageId)
  if (api && snapshot) {
    void api.publishState(snapshot).catch(() => undefined)
  }
}

/** Main-renderer side of a browser page popout: hands the guest over, mirrors state out and applies forwarded writes. */
export function BrowserPopoutCoordinator(): null {
  const poppedOutPageIds = useAppStore((s) => s.browserPoppedOutPageIds)
  const handedOff = useRef(new Set<string>())

  // Runs after the pane's unmount in the same commit, so it cannot recreate the guest released here.
  useEffect(() => {
    const api = window.api.browserPopout
    if (!api) {
      return
    }
    for (const pageId of handedOff.current) {
      if (!poppedOutPageIds[pageId]) {
        handedOff.current.delete(pageId)
      }
    }
    for (const pageId of Object.keys(poppedOutPageIds)) {
      if (handedOff.current.has(pageId)) {
        continue
      }
      handedOff.current.add(pageId)
      void releaseMainWindowGuest(pageId)
        .then(() => api.open(pageId))
        .then((opened) => {
          if (!opened) {
            useAppStore.getState().setBrowserPagePoppedOut(pageId, false)
          }
        })
        .catch(() => useAppStore.getState().setBrowserPagePoppedOut(pageId, false))
    }
  }, [poppedOutPageIds])

  useEffect(() => {
    const api = window.api.browserPopout
    if (!api) {
      return
    }
    const offOpenChanged = api.onOpenChanged(({ pageId, open }) => {
      if (!open) {
        useAppStore.getState().setBrowserPagePoppedOut(pageId, false)
      }
    })
    const offRequested = api.onStateRequested(({ pageId }) => {
      if (useAppStore.getState().browserPoppedOutPageIds[pageId]) {
        publishSnapshot(pageId)
      }
    })
    const offIntent = api.onIntent(({ pageId, intent }) => applyBrowserPopoutIntent(pageId, intent))
    const offStore = useAppStore.subscribe((next, previous) => {
      for (const pageId of Object.keys(next.browserPoppedOutPageIds)) {
        // A closed tab or worktree takes its popout with it.
        if (!findPage(next.browserPagesByWorkspace, pageId)) {
          void api.close(pageId)
          next.setBrowserPagePoppedOut(pageId, false)
          continue
        }
        if (
          next.browserPagesByWorkspace !== previous.browserPagesByWorkspace ||
          next.browserTabsByWorktree !== previous.browserTabsByWorktree ||
          next.browserAnnotationsByPageId !== previous.browserAnnotationsByPageId ||
          next.browserCertificateFailuresByPageId !== previous.browserCertificateFailuresByPageId
        ) {
          publishSnapshot(pageId)
        }
      }
    })
    return () => {
      offOpenChanged()
      offRequested()
      offIntent()
      offStore()
    }
  }, [])
  return null
}
