import { useEffect, type RefObject } from 'react'
import { REMOTE_BROWSER_PAGE_ID_ATTRIBUTE } from '../../../../../shared/history-swipe/history-swipe-surface-targets'
import { getRemoteBrowserHistoryMethod } from './remote-browser-page-input-model'

type RemoteHistoryMethod = NonNullable<ReturnType<typeof getRemoteBrowserHistoryMethod>>

function pageIdOf(element: HTMLElement): string | null {
  const pane = element.closest(`[${REMOTE_BROWSER_PAGE_ID_ATTRIBUTE}]`)
  return pane?.getAttribute(REMOTE_BROWSER_PAGE_ID_ATTRIBUTE) ?? null
}

/** Mouse back/forward buttons (over toolbar or page) and trackpad swipes step the streamed page's host history. */
export function useRemoteBrowserPagePointerHistory({
  isActive,
  remoteViewportRef,
  runRemoteNavigation
}: {
  isActive: boolean
  remoteViewportRef: RefObject<HTMLDivElement | null>
  runRemoteNavigation: (method: RemoteHistoryMethod) => Promise<void> | void
}): void {
  useEffect(() => {
    const viewport = remoteViewportRef.current
    if (!isActive || !viewport) {
      return
    }
    const surface = viewport.closest<HTMLElement>('[data-testid="remote-browser-pane"]') ?? viewport
    // Why both: in the paired web client the outer browser would also step its own history unless
    // the press is claimed.
    const claimSideButton = (event: MouseEvent): RemoteHistoryMethod | null => {
      const method = getRemoteBrowserHistoryMethod(event.button)
      if (method) {
        event.preventDefault()
      }
      return method
    }
    const handleMouseUp = (event: MouseEvent): void => {
      const method = claimSideButton(event)
      if (method) {
        // Why: the page steps its own history; the workspace's Back button listener must not also run behind it.
        event.stopPropagation()
        void runRemoteNavigation(method)
      }
    }
    const unsubscribeSwipe = window.api.ui.onBrowserHistoryNavigate(
      ({ browserPageId, direction }) => {
        if (browserPageId !== pageIdOf(viewport)) {
          return
        }
        void runRemoteNavigation(direction === 'back' ? 'browser.back' : 'browser.forward')
      }
    )
    surface.addEventListener('mousedown', claimSideButton)
    surface.addEventListener('mouseup', handleMouseUp)
    return () => {
      unsubscribeSwipe()
      surface.removeEventListener('mousedown', claimSideButton)
      surface.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isActive, remoteViewportRef, runRemoteNavigation])
}
