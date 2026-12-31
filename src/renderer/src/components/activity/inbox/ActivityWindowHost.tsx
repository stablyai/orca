import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { createListenerSet } from '#shared/collections/listener-set'
import { ACTIVITY_WINDOW_FRAME_NAME } from '#shared/app-lifecycle/windows/activity-window-frame'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  SidebarLoadingBoundary,
  SidebarLoadingStatus
} from '@/components/sidebar/SidebarLoadingStatus'
import { PortalContainerContext } from '@/components/ui/portal-container-context'
import { useTranslate } from '@/i18n/use-translate'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import {
  copyPageStyles,
  copyRootAttributes,
  followPageStyles,
  openBlankWindow
} from '@/lib/dom/blank-window'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'

const ActivityInbox = lazyWithPreload(() => import('./ActivityInbox'))

let open = false
const openListeners = createListenerSet()

export function setActivityWindowOpen(next: boolean): void {
  if (open !== next) {
    open = next
    openListeners.notify()
  }
}

export function useActivityWindowOpen(): boolean {
  return useSyncExternalStore(openListeners.subscribe, () => open)
}

/** Mounted with the app, so the window stays open while the sidebar shows something else. */
export function ActivityWindowHost(): React.JSX.Element | null {
  const shown = useActivityWindowOpen()
  const enabled = useAppStoreFields(['settings', 'appRailIntroStage'], selectActivityInboxEnabled)
  return shown && enabled ? <ActivityWindow /> : null
}

/** The same inbox, rendered from this window into a blank child window, so rows open agents here. */
function ActivityWindow(): React.JSX.Element | null {
  const t = useTranslate()
  const title = t('appRail.activity', 'Activity')
  const readFilter = useAppStoreKey('agentsReadFilter')
  const [body, setBody] = useState<HTMLElement | null>(null)
  const childDocument = useRef<Document | null>(null)

  useEffect(() => {
    const child = openBlankWindow(ACTIVITY_WINDOW_FRAME_NAME)
    if (!child) {
      setActivityWindowOpen(false)
      return
    }
    const target = child.document
    const copies = new Map<Node, HTMLElement>()
    copyPageStyles(target, copies).catch((error) =>
      console.warn('[activity-window] styles:', error)
    )
    const stopStyles = followPageStyles(target, copies)
    // Theme and appearance live on <html>: follow them while the window is open.
    const appearance = new MutationObserver(() =>
      copyRootAttributes(document.documentElement, target.documentElement)
    )
    appearance.observe(document.documentElement, { attributes: true })
    // Closed from its own title bar, or by main when this page reloads.
    const onClosed = (): void => setActivityWindowOpen(false)
    child.addEventListener('pagehide', onClosed)
    childDocument.current = target
    setBody(target.body)
    return () => {
      appearance.disconnect()
      stopStyles()
      child.removeEventListener('pagehide', onClosed)
      child.close()
    }
  }, [])

  useEffect(() => {
    if (childDocument.current) {
      childDocument.current.title = title
    }
  }, [body, title])

  if (!body) {
    return null
  }
  return createPortal(
    <PortalContainerContext value={body}>
      <div className="flex h-screen flex-col bg-worktree-sidebar text-foreground">
        <RecoverableRenderErrorBoundary boundaryId="activity.window" surface="sidebar">
          <SidebarLoadingBoundary section="activity">
            <ActivityInbox.WithFallback
              fallback={<SidebarLoadingStatus section="activity" />}
              readFilter={readFilter}
              setReadFilter={appStoreActions.setAgentsReadFilter}
              listOnly
            />
          </SidebarLoadingBoundary>
        </RecoverableRenderErrorBoundary>
      </div>
    </PortalContainerContext>,
    body
  )
}
