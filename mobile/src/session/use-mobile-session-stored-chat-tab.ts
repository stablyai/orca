import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useRef, useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { storedSessionTabForPane } from './tabs/notification-pane-tab'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { useOwnsShellRequest } from './session-shell-request'
import { useSessionRouteRequest } from './use-session-route-request'

/**
 * A relaunch opens on the chat the stored strip had active when the phone holds a copy of it, until the
 * host's first snapshot picks the tab. Other tabs wait for that snapshot, so the body says connecting or offline.
 */
export function useMobileSessionStoredChatTab(
  scope: Pick<MobileSessionGroups, 'route' | 'tabState' | 'selection' | 'nativeChat'>
): void {
  const { hostId, worktreeId } = scope.route
  const {
    sessionTabs,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    appliedSnapshotMarkerRef,
    setActiveSessionTabId
  } = scope.tabState
  const { activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  const {
    nativeChatTranscriptIsLocalReadable,
    nativeChatController: { sessionViewReady, isTabChatView }
  } = scope.nativeChat
  // Paint the named pane immediately when cached; live reconciliation in useNotificationPaneNavigation stays authoritative.
  const client = usePageBridgeClient()
  const ownsShellRequest = useOwnsShellRequest()
  const search = useLocalSearchParams<{
    paneKey?: string | string[]
    [SESSION_PANE_INTENT_PARAM]?: string | string[]
  }>()
  const urlPaneKey = firstParam(search.paneKey).trim() || null
  const urlIntent = firstParam(search[SESSION_PANE_INTENT_PARAM]).trim() || null
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const requestedPaneKey = paneRequest?.value.trim() || null
  const [initialShellRoute] = useState<{ intent: string | null; paneKey: string | null }>(() => {
    const shellParams = ownsShellRequest ? client.getShellSession()?.route?.params : undefined
    const shellIntent = firstParam(shellParams?.[SESSION_PANE_INTENT_PARAM]).trim() || null
    const shellPaneKey = firstParam(shellParams?.paneKey).trim() || null
    return {
      intent: shellIntent ?? urlIntent,
      paneKey: shellPaneKey ?? (shellIntent ? null : urlPaneKey)
    }
  })
  const explicitEmptyPaneRequest =
    (paneRequest !== null && requestedPaneKey === null) ||
    (paneRequest === null &&
      initialShellRoute.intent !== null &&
      initialShellRoute.paneKey === null)
  const activeIntentRef = useRef<string | null>(initialShellRoute.intent)
  const lastShellPaneKeyRef = useRef<string | null>(initialShellRoute.paneKey)
  const lastUrlIntentRef = useRef<string | null>(urlIntent)
  const lastUrlPaneKeyRef = useRef<string | null>(urlPaneKey)
  const routeGenerationRef = useRef(0)
  const latestPaneRequestRef = useRef(paneRequest)
  const sawPaneRequestRef = useRef(paneRequest !== null)
  const restoredTabIdRef = useRef<string | null>(null)
  const storedActiveTab =
    sessionViewReady && !explicitEmptyPaneRequest
      ? storedSessionTabForPane(sessionTabs, requestedPaneKey)
      : null
  const storedChat =
    storedActiveTab &&
    (storedActiveTab.type === 'agent-session' || isTabChatView(storedActiveTab.id))
      ? storedTabChatTranscriptIdentity(
          hostId,
          worktreeId,
          storedActiveTab,
          nativeChatTranscriptIsLocalReadable
        )
      : null
  const storedChatTabId = storedChat ? storedActiveTab?.id : undefined
  const storedChatTabType = storedChat ? storedActiveTab?.type : undefined

  // Invalidate pending transcript reads synchronously when a newer shell pane request arrives.
  useEffect(() => {
    return client.onRouteUpdate((route) => {
      const nextIntent = firstParam(route?.params?.[SESSION_PANE_INTENT_PARAM]).trim() || null
      const nextPaneKey = firstParam(route?.params?.paneKey).trim() || null
      const intentChanged = nextIntent !== null && nextIntent !== activeIntentRef.current
      if (intentChanged) {
        activeIntentRef.current = nextIntent
      }
      const paneChanged = nextPaneKey !== null && nextPaneKey !== lastShellPaneKeyRef.current
      if (intentChanged || paneChanged) {
        routeGenerationRef.current += 1
        lastShellPaneKeyRef.current = nextPaneKey
      }
    })
  }, [client])

  useEffect(() => {
    if (urlIntent !== lastUrlIntentRef.current) {
      lastUrlIntentRef.current = urlIntent
      if (urlIntent !== null) {
        activeIntentRef.current = urlIntent
      }
    }
    if (urlPaneKey !== lastUrlPaneKeyRef.current) {
      lastUrlPaneKeyRef.current = urlPaneKey
      if (urlPaneKey !== null) {
        lastShellPaneKeyRef.current = urlPaneKey
      }
    }
    latestPaneRequestRef.current = paneRequest
    if (paneRequest !== null) {
      sawPaneRequestRef.current = true
    }
    if (appliedSnapshotMarkerRef.current.version !== -1 || pendingSelectionRef.current !== null) {
      restoredTabIdRef.current = null
      return
    }
    const clearRestoredTab = (): void => {
      const restoredId = restoredTabIdRef.current
      if (restoredId === null) {
        return
      }
      restoredTabIdRef.current = null
      if (selectedSessionTabIdRef.current === restoredId) {
        selectedSessionTabIdRef.current = null
      }
      if (activeSessionTabIdRef.current === restoredId) {
        activeSessionTabIdRef.current = null
        activeSessionTabTypeRef.current = null
        setActiveSessionTabId(null)
      }
    }
    // Wait for live reconciliation on an explicit empty pane request or an unadmitted guarded request.
    if (explicitEmptyPaneRequest || (paneRequest === null && sawPaneRequestRef.current)) {
      clearRestoredTab()
      return
    }
    if (!storedChat || !storedChatTabId || !storedChatTabType) {
      clearRestoredTab()
      return
    }
    if (
      activeSessionTabIdRef.current !== null &&
      activeSessionTabIdRef.current !== restoredTabIdRef.current
    ) {
      return
    }
    let current = true
    const generation = routeGenerationRef.current
    const open = (held: unknown): void => {
      if (
        !current ||
        routeGenerationRef.current !== generation ||
        latestPaneRequestRef.current !== paneRequest ||
        appliedSnapshotMarkerRef.current.version !== -1 ||
        pendingSelectionRef.current !== null ||
        (activeSessionTabIdRef.current !== null &&
          activeSessionTabIdRef.current !== restoredTabIdRef.current)
      ) {
        return
      }
      if (!held) {
        if (restoredTabIdRef.current !== null && restoredTabIdRef.current !== storedChatTabId) {
          clearRestoredTab()
        }
        return
      }
      const previousRestoredId = restoredTabIdRef.current
      activeSessionTabTypeRef.current = storedChatTabType
      activeSessionTabIdRef.current = storedChatTabId
      // Hold the notification target across the first live snapshot so it does not flash the host's previous active tab before useNotificationPaneNavigation reconciles.
      if (
        requestedPaneKey !== null &&
        (selectedSessionTabIdRef.current === null ||
          selectedSessionTabIdRef.current === previousRestoredId)
      ) {
        selectedSessionTabIdRef.current = storedChatTabId
      }
      restoredTabIdRef.current = storedChatTabId
      setActiveSessionTabId(storedChatTabId)
    }
    const held = peekStoredChatTranscript(storedChat)
    if (held === undefined) {
      if (restoredTabIdRef.current !== null && restoredTabIdRef.current !== storedChatTabId) {
        clearRestoredTab()
      }
      void readStoredChatTranscript(storedChat).then(open)
    } else {
      open(held)
    }
    return () => {
      current = false
    }
  }, [
    activeSessionTabIdRef,
    activeSessionTabTypeRef,
    appliedSnapshotMarkerRef,
    explicitEmptyPaneRequest,
    paneRequest,
    pendingSelectionRef,
    requestedPaneKey,
    selectedSessionTabIdRef,
    setActiveSessionTabId,
    storedChat,
    storedChatTabId,
    storedChatTabType,
    urlIntent,
    urlPaneKey
  ])
}
