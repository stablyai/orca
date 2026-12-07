import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
import type { StructuredSessionOpenSource } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { useEffect, useRef } from 'react'
import { BOT_ITEMS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { usePageBridgeClientIfPresent } from '../../transport/connection/client-context.web'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import { useSessionRouteRequest } from '../use-session-route-request'
import type { MobileSessionTab } from './mobile-session-tabs'
import { notificationPaneTab } from './notification-pane-tab'

// The document at / receives pane requests through shell init, except the opening tap of a session reached by an in-page hop.
// Erase every arrival to repair lost clears, but switch once per value/intent so replay cannot undo a later tab pick.
// Retain the request until terminal inventory arrives and acknowledge to the shell only after selecting the pane.
export function useNotificationPaneNavigation({
  sessionTabs,
  terminalsLoaded,
  connState,
  switchSessionTab,
  worktreeId,
  openNativeSession
}: {
  sessionTabs: MobileSessionTab[]
  terminalsLoaded: boolean
  connState?: string
  switchSessionTab: (tab: MobileSessionTab) => void
  worktreeId?: string
  openNativeSession?: (source: StructuredSessionOpenSource) => Promise<boolean>
}) {
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const bridgeClient = usePageBridgeClientIfPresent()
  const executionHost = useWorkspaceExecutionHost()
  const applied = useRef<typeof request>(null)
  const latestRequest = useRef<typeof request>(request)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    latestRequest.current = request
    const paneKey = request?.value
    if (!request || applied.current === request) {
      return
    }
    if (!paneKey || !terminalsLoaded) {
      return
    }
    const acknowledge = (): void => {
      if (worktreeId) {
        bridgeClient?.notifyPaneTargetApplied({
          worktreeId,
          paneKey,
          ...(request.intent ? { paneIntent: request.intent } : {}),
          ...(executionHost ? { executionHost } : {})
        })
      }
    }
    const openAndAcknowledge = (source: StructuredSessionOpenSource): void => {
      if (!openNativeSession) {
        return
      }
      void openNativeSession(source).then(
        (selected) => {
          if (selected && mounted.current && latestRequest.current === request) {
            acknowledge()
          }
        },
        () => {}
      )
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
      if (tab.type === 'agent-session' && openNativeSession && worktreeId) {
        openAndAcknowledge({
          kind: 'notification',
          sessionId: tab.sessionId,
          worktreeId,
          agent: tab.agent
        })
      } else {
        switchSessionTab(tab)
        acknowledge()
      }
    } else if (openNativeSession && worktreeId) {
      const sessionId = structuredSessionIdFromNotificationPane(paneKey)
      if (sessionId) {
        applied.current = request
        openAndAcknowledge({ kind: 'notification', sessionId, worktreeId })
      }
    }
  }, [
    bridgeClient,
    executionHost,
    request,
    connState,
    sessionTabs,
    switchSessionTab,
    terminalsLoaded,
    worktreeId,
    openNativeSession
  ])
}
