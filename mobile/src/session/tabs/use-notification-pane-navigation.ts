import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
import type { StructuredSessionOpenSource } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { useEffect, useRef } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../../navigation/route-param-reader'
import { usePageBridgeClient } from '../../transport/connection/client-context.web'
import { BOT_ITEMS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { useSessionRouteRequest } from '../use-session-route-request'
import type { MobileSessionTab } from './mobile-session-tabs'
import { notificationPaneTab } from './notification-pane-tab'

// The document at / receives pane requests through shell init, except the opening tap of a session reached by an in-page hop.
// Apply each tap intent once, even when it targets the same pane as an earlier tap.
// Retain the request until terminal inventory arrives.
export function useNotificationPaneNavigation({
  sessionTabs,
  terminalsLoaded,
  connState,
  switchSessionTab,
  worktreeId,
  openNativeSession,
  setTabView,
  awaitingInitialRouteOpenRef
}: {
  sessionTabs: MobileSessionTab[]
  terminalsLoaded: boolean
  connState?: string
  switchSessionTab: (tab: MobileSessionTab) => void
  worktreeId?: string
  openNativeSession?: (source: StructuredSessionOpenSource) => Promise<void>
  /** Applies the view a tap asked for (paneView), over the stored per-tab override. */
  setTabView?: (tabId: string, view: 'terminal' | 'chat') => void
  awaitingInitialRouteOpenRef?: { current: boolean | string }
}) {
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const applied = useRef<typeof request>(null)
  const paneViews = usePaneViewByPaneKey()

  useEffect(() => {
    const paneKey = request?.value
    if (!request || applied.current === request || !paneKey) {
      return
    }
    setPendingOpenTarget({ awaitingInitialRouteOpenRef }, false)
    if (!terminalsLoaded) {
      return
    }
    if (paneKey === BOT_ITEMS_OPEN_PANE_KEY) {
      applied.current = request
      return
    }
    const tab = notificationPaneTab(sessionTabs, paneKey)
    if (
      openNativeSession &&
      connState !== undefined &&
      connState !== 'connected' &&
      (tab?.type === 'agent-session' || structuredSessionIdFromNotificationPane(paneKey))
    ) {
      return
    }
    // A pre-reconnect inventory can predate the pane named by the push.
    if (tab) {
      applied.current = request
      // The view rides with its paneKey; a tap that named none leaves the stored per-tab view alone.
      const view = paneViews.current.get(paneKey)
      paneViews.current.delete(paneKey)
      if (tab.type === 'terminal' && (view === 'terminal' || view === 'chat')) {
        setTabView?.(tab.id, view)
      }
      if (tab.type === 'agent-session' && openNativeSession && worktreeId) {
        void openNativeSession({
          kind: 'notification',
          sessionId: tab.sessionId,
          worktreeId,
          agent: tab.agent
        })
      } else {
        switchSessionTab(tab)
      }
    } else if (openNativeSession && worktreeId) {
      const sessionId = structuredSessionIdFromNotificationPane(paneKey)
      if (sessionId) {
        applied.current = request
        void openNativeSession({ kind: 'notification', sessionId, worktreeId })
      }
    }
  }, [
    request,
    connState,
    sessionTabs,
    switchSessionTab,
    terminalsLoaded,
    worktreeId,
    openNativeSession,
    setTabView,
    paneViews,
    awaitingInitialRouteOpenRef
  ])
}

/** The view (`terminal` | `chat`) each paneKey arrival asked for, from the same source as the paneKey. */
function usePaneViewByPaneKey() {
  const client = usePageBridgeClient()
  const urlParams = useLocalSearchParams<{
    paneKey?: string | string[]
    paneView?: string | string[]
  }>()
  const urlPaneKey = firstParam(urlParams.paneKey) || null
  const urlPaneView = firstParam(urlParams.paneView) || null
  const views = useRef(new Map<string, string | null>())
  const seeded = useRef(false)
  if (!seeded.current) {
    seeded.current = true
    // The shell's pane wins over the URL, as in the paneKey request itself.
    const shell = client.getShellSession()?.route?.params
    if (shell?.paneKey) {
      views.current.set(shell.paneKey, shell.paneView ?? null)
    } else if (urlPaneKey) {
      views.current.set(urlPaneKey, urlPaneView)
    }
  }
  useEffect(() => {
    if (urlPaneKey) {
      views.current.set(urlPaneKey, urlPaneView)
    }
  }, [urlPaneKey, urlPaneView])
  useEffect(
    () =>
      client.onRouteUpdate((route) => {
        const paneKey = route?.params?.paneKey
        if (paneKey) {
          views.current.set(paneKey, route?.params?.paneView ?? null)
        }
      }),
    [client]
  )
  return views
}
