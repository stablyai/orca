import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
import type { StructuredSessionOpenSource } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { useEffect, useRef } from 'react'
import { BOT_ITEMS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { useSessionRouteRequest } from '../use-session-route-request'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { liveItemTab, notificationPaneTab } from './notification-pane-tab'

// The document at / receives pane requests through shell init, except the opening tap of a session reached by an in-page hop.
// Apply each tap intent once, even when it targets the same pane as an earlier tap.
// Retain the request until terminal inventory arrives.
export function useNotificationPaneNavigation({
  showToast,
  sessionTabs,
  terminalsLoaded,
  connState,
  switchSessionTab,
  worktreeId,
  openNativeSession,
  awaitingInitialRouteOpenRef
}: {
  showToast?: (message: string, duration: number) => void
  sessionTabs: MobileSessionTab[]
  terminalsLoaded: boolean
  connState?: string
  switchSessionTab: (tab: MobileSessionTab) => void
  worktreeId?: string
  openNativeSession?: (source: StructuredSessionOpenSource) => Promise<void>
  awaitingInitialRouteOpenRef?: { current: boolean | string }
}) {
  const t = useMobileTranslation()
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const applied = useRef<typeof request>(null)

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
    const live = liveItemTab(sessionTabs, paneKey)
    if (live !== undefined) {
      applied.current = request
      if (live && (connState === undefined || connState === 'connected')) {
        switchSessionTab(live)
      } else {
        showToast?.(
          t(
            'bots.items.link.sessionUnavailable',
            'No single open session found on this computer. It may be closed or asleep.'
          ),
          2400
        )
      }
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
    t,
    showToast,
    connState,
    sessionTabs,
    switchSessionTab,
    terminalsLoaded,
    worktreeId,
    openNativeSession,
    awaitingInitialRouteOpenRef
  ])
}
