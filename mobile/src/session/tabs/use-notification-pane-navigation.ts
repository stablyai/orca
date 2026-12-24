import { isStructuredAgentId } from '../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isBotGroupMemberSession } from '../../../../src/shared/bots/bot-group'
import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
import type { StructuredSessionOpenSource } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { useEffect, useRef } from 'react'
import { BOT_ITEMS_OPEN_PANE_KEY } from '../../bots/items/bot-items-page-host'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import type { OpenMobileNativeSessionOptions } from '../use-mobile-structured-session-opening'
import { useSessionRouteRequest } from '../use-session-route-request'
import type { MobileSessionTab } from './mobile-session-tabs'
import { notificationPaneTab } from './notification-pane-tab'
import type { SwitchSessionTabOptions } from './use-mobile-session-tab-switching'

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
  awaitingInitialRouteOpenRef,
  replacementRequest = null
}: {
  sessionTabs: MobileSessionTab[]
  terminalsLoaded: boolean
  connState?: string
  switchSessionTab: (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => void
  worktreeId?: string
  openNativeSession?: (
    source: StructuredSessionOpenSource,
    options?: OpenMobileNativeSessionOptions
  ) => Promise<void>
  awaitingInitialRouteOpenRef?: { current: boolean | string }
  /** Stands in for the route's request: the Home Chat that replaced the one it named. */
  replacementRequest?: { value: string; acknowledge?: () => void } | null
}) {
  const routeRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const request = replacementRequest ?? routeRequest
  const applied = useRef<typeof request>(null)
  const optimisticAttemptRef = useRef(0)

  useEffect(
    () => () => {
      optimisticAttemptRef.current += 1
    },
    [worktreeId, connState]
  )

  useEffect(() => {
    const paneKey = request?.value
    if (!request || applied.current === request || !paneKey) {
      return
    }
    setPendingOpenTarget({ awaitingInitialRouteOpenRef }, false)
    if (!terminalsLoaded) {
      return
    }
    const acknowledge = request.acknowledge
    if (paneKey === BOT_ITEMS_OPEN_PANE_KEY) {
      applied.current = request
      optimisticAttemptRef.current += 1
      acknowledge?.()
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
      const attempt = ++optimisticAttemptRef.current
      if (tab.type === 'agent-session' && openNativeSession && worktreeId) {
        // A group member's chat opens as its room even when a tab for it is already here.
        if (isStructuredAgentId(tab.agent) && !isBotGroupMemberSession(tab.sessionId)) {
          // Switch to an already-known chat tab immediately; fall back to locate/reveal only if host activation rejects it.
          switchSessionTab(tab, {
            onActivationFailed: () => {
              if (optimisticAttemptRef.current !== attempt) {
                return
              }
              void openNativeSession(
                {
                  kind: 'notification',
                  sessionId: tab.sessionId,
                  worktreeId,
                  agent: tab.agent
                },
                {
                  failedTabId: tab.id,
                  isCancelled: () => optimisticAttemptRef.current !== attempt
                }
              )
            }
          })
          acknowledge?.()
        } else {
          void openNativeSession(
            {
              kind: 'notification',
              sessionId: tab.sessionId,
              worktreeId,
              agent: tab.agent
            },
            { isCancelled: () => optimisticAttemptRef.current !== attempt }
          ).then(acknowledge)
        }
      } else {
        switchSessionTab(tab)
        acknowledge?.()
      }
    } else if (openNativeSession && worktreeId) {
      const sessionId = structuredSessionIdFromNotificationPane(paneKey)
      if (sessionId) {
        applied.current = request
        const attempt = ++optimisticAttemptRef.current
        void openNativeSession(
          { kind: 'notification', sessionId, worktreeId },
          { isCancelled: () => optimisticAttemptRef.current !== attempt }
        ).then(acknowledge)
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
    awaitingInitialRouteOpenRef
  ])
}
