import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useState } from 'react'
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
    activeSessionTabId,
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
  const urlPaneKey = firstParam(useLocalSearchParams<{ paneKey?: string | string[] }>().paneKey)
  const [requestedPaneKey] = useState<string | null>(() => {
    const shellParams = ownsShellRequest ? client.getShellSession()?.route?.params : undefined
    const shellPaneKey = firstParam(shellParams?.paneKey).trim()
    if (shellPaneKey) {
      return shellPaneKey
    }
    // Match useSessionRouteRequest: a shell intent without a paneKey supersedes any stale boot URL paneKey.
    if (firstParam(shellParams?.[SESSION_PANE_INTENT_PARAM]).trim()) {
      return null
    }
    const trimmedUrl = urlPaneKey.trim()
    return trimmedUrl || null
  })
  const storedActiveTab =
    activeSessionTabId === null && sessionViewReady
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
  useEffect(() => {
    if (!storedChat || !storedChatTabId || !storedChatTabType) {
      return
    }
    let current = true
    const open = (held: unknown): void => {
      if (
        current &&
        held &&
        appliedSnapshotMarkerRef.current.version === -1 &&
        pendingSelectionRef.current === null
      ) {
        activeSessionTabTypeRef.current = storedChatTabType
        activeSessionTabIdRef.current = storedChatTabId
        // Hold the notification target across the first live snapshot so it does not flash the host's previous active tab before useNotificationPaneNavigation reconciles.
        if (requestedPaneKey !== null && selectedSessionTabIdRef.current === null) {
          selectedSessionTabIdRef.current = storedChatTabId
        }
        setActiveSessionTabId(storedChatTabId)
      }
    }
    const held = peekStoredChatTranscript(storedChat)
    if (held === undefined) {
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
    pendingSelectionRef,
    requestedPaneKey,
    selectedSessionTabIdRef,
    setActiveSessionTabId,
    storedChat,
    storedChatTabId,
    storedChatTabType
  ])
}
