import { Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { useAppStore } from '../../store/index'
import {
  shouldShowUnexpectedSignoutCard,
  unexpectedSignoutEventIdOf
} from './unexpected-signout-visibility'
import { appStoreActions } from '@/store/actions'

const LazyUnexpectedSignoutCardBody = lazyWithRetry(
  () =>
    import('./UnexpectedSignoutCardBody').then((module) => ({
      default: module.UnexpectedSignoutCardBody
    })),
  { reloadKey: 'unexpected-signout-card-body' }
)

function readPreviewFlag(): boolean {
  if (!import.meta.env.DEV) {
    return false
  }
  try {
    if (new URLSearchParams(window.location.search).get('showSignoutCard') === '1') {
      return true
    }
    return window.localStorage.getItem('orca-debug-show-signout-card') === '1'
  } catch {
    return false
  }
}

export function UnexpectedSignoutCard(): React.JSX.Element | null {
  const authStatus = useAppStore((s) => s.orcaProfileAuthStatus)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const persistedDismissedEventId = useAppStore((s) => s.dismissedUnexpectedSignoutVersion)
  const dismissedEventIds = useAppStore((s) => s.unexpectedSignoutDismissedVersions)
  const dismissForEvent = appStoreActions.dismissUnexpectedSignoutCard
  const [authRefreshReady, setAuthRefreshReady] = useState(false)
  const [preview] = useState(readPreviewFlag)
  const [previewDismissed, setPreviewDismissed] = useState(false)
  const [shownEvent, setShownEvent] = useState<{
    eventId: string
    phase: 'visible' | 'closed'
  } | null>(null)
  const windowVisible = useSyncExternalStore(
    subscribeWindowParkVisibility,
    getWindowParkVisible,
    () => true
  )

  useEffect(() => {
    let cancelled = false
    let attempts = 0
    let retryTimer: number | null = null
    const refresh = (): void => {
      attempts += 1
      void useAppStore
        .getState()
        .fetchOrcaProfileAuthStatus()
        .then((status) => {
          if (cancelled) {
            return
          }
          if (status != null) {
            setAuthRefreshReady(true)
          } else if (attempts < 3) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null
              refresh()
            }, 500)
          }
        })
    }
    refresh()
    return () => {
      cancelled = true
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
      }
    }
  }, [])

  const signoutEventId = unexpectedSignoutEventIdOf(authStatus)
  const appearance =
    signoutEventId !== null && shownEvent?.eventId === signoutEventId ? shownEvent.phase : 'unseen'
  const allDismissedEventIds =
    persistedDismissedEventId !== null && !dismissedEventIds.includes(persistedDismissedEventId)
      ? [...dismissedEventIds, persistedDismissedEventId]
      : dismissedEventIds
  const eligible = shouldShowUnexpectedSignoutCard({
    authStatus,
    persistedUIReady,
    dismissedEventIds: appearance === 'visible' ? [] : allDismissedEventIds
  })
  const visible = preview
    ? persistedUIReady && !previewDismissed
    : authRefreshReady && appearance !== 'closed' && eligible

  // Record the first appearance only once the main window is actually visible so a hidden window cannot spend it.
  useEffect(() => {
    if (preview) {
      return
    }
    if (visible && windowVisible && appearance === 'unseen' && signoutEventId !== null) {
      setShownEvent({ eventId: signoutEventId, phase: 'visible' })
      dismissForEvent(signoutEventId)
    } else if (!visible && shownEvent?.phase === 'visible') {
      setShownEvent({ eventId: shownEvent.eventId, phase: 'closed' })
    }
  }, [preview, visible, windowVisible, appearance, signoutEventId, shownEvent, dismissForEvent])

  if (!visible || (!preview && !windowVisible && appearance === 'unseen')) {
    return null
  }

  const email = authStatus?.cloud?.email?.trim() || null
  const canConnect = authStatus?.configured === true

  const handleDismiss = (): void => {
    if (preview) {
      setPreviewDismissed(true)
    } else if (signoutEventId !== null) {
      dismissForEvent(signoutEventId)
      setShownEvent({ eventId: signoutEventId, phase: 'closed' })
    } else if (shownEvent !== null) {
      setShownEvent({ eventId: shownEvent.eventId, phase: 'closed' })
    }
  }

  return (
    <Suspense fallback={null}>
      <LazyUnexpectedSignoutCardBody
        email={email}
        canConnect={canConnect}
        onDismiss={handleDismiss}
      />
    </Suspense>
  )
}
