import type { MobileSessionGroups } from './mobile-session-groups'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { opensBotItems, storedSessionTabForPane } from './tabs/notification-pane-tab'
import { useSessionRouteRequest } from './use-session-route-request'

/**
 * A relaunch opens on the chat the stored strip had active, or the one a notification names, when the phone
 * holds a copy of it or the host is connected, until the host's first snapshot picks the tab. Other tabs wait
 * for that snapshot, so the body says connecting or offline.
 */
export function useMobileSessionStoredChatTab(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'tabState' | 'selection' | 'nativeChat'>
): void {
  const { hostId, worktreeId } = scope.route
  const connected = scope.connection.connState === 'connected'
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
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const [openedOnPane] = useState(request !== null)
  const paneKey = opensBotItems(request?.value) ? '' : request?.value
  const opensActiveTab = request === null && !openedOnPane
  const restoredTabIdRef = useRef<string | null>(null)
  // Layout effect: a chat a newer request replaced is cleared before it can paint.
  useLayoutEffect(() => {
    const awaitsHost = () =>
      appliedSnapshotMarkerRef.current.version === -1 && pendingSelectionRef.current === null
    if (!sessionViewReady || !awaitsHost() || (!paneKey && !opensActiveTab)) {
      return
    }
    const tab = storedSessionTabForPane(sessionTabs, paneKey)
    const show = (next: MobileSessionTab | null): void => {
      const id = next?.id ?? null
      restoredTabIdRef.current = id
      activeSessionTabTypeRef.current = next?.type ?? null
      activeSessionTabIdRef.current = id
      if (paneKey) {
        // The first snapshot keeps the named chat instead of flashing the host's active tab.
        selectedSessionTabIdRef.current = id
      }
      setActiveSessionTabId(id)
    }
    if (activeSessionTabId !== null) {
      if (paneKey && restoredTabIdRef.current === activeSessionTabId) {
        show(tab?.id === activeSessionTabId ? tab : null)
      }
      return
    }
    const chat =
      tab && (tab.type === 'agent-session' || isTabChatView(tab.id))
        ? storedTabChatTranscriptIdentity(
            hostId,
            worktreeId,
            tab,
            nativeChatTranscriptIsLocalReadable
          )
        : null
    if (!chat) {
      return
    }
    // Connected, a named chat draws its own loading line; offline only a held copy has something to show.
    if (paneKey && connected && tab?.type === 'agent-session') {
      show(tab)
      return
    }
    let current = true
    const open = (held: unknown): void => {
      if (current && held && awaitsHost()) {
        show(tab)
      }
    }
    const held = peekStoredChatTranscript(chat)
    if (held === undefined) {
      void readStoredChatTranscript(chat).then(open)
    } else {
      open(held)
    }
    return () => {
      current = false
    }
  }, [
    activeSessionTabId,
    activeSessionTabIdRef,
    activeSessionTabTypeRef,
    appliedSnapshotMarkerRef,
    connected,
    hostId,
    isTabChatView,
    nativeChatTranscriptIsLocalReadable,
    opensActiveTab,
    paneKey,
    pendingSelectionRef,
    selectedSessionTabIdRef,
    sessionTabs,
    sessionViewReady,
    setActiveSessionTabId,
    worktreeId
  ])
}
