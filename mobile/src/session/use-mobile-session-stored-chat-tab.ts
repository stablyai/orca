import type { MobileSessionGroups } from './mobile-session-groups'
import { useLayoutEffect, useRef, useState } from 'react'
import { botItemUidOfPaneKey } from '../../../src/shared/bots/chats/bot-notification-pane-keys'
import { BOT_ITEMS_OPEN_PANE_KEY } from '../bots/items/bot-items-page-host'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { storedSessionTabForPane } from './tabs/notification-pane-tab'
import { useSessionRouteRequest } from './use-session-route-request'

/**
 * A relaunch opens on the chat the stored strip had active, or the one a notification names, when the phone
 * holds a copy of it, until the host's first snapshot picks the tab. Other tabs wait for that snapshot, so
 * the body says connecting or offline.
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
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const [openedOnPane] = useState(request !== null)
  // Items open over the chat, so they never replace it.
  const opensItems =
    request?.value === BOT_ITEMS_OPEN_PANE_KEY || botItemUidOfPaneKey(request?.value) !== null
  const paneKey = opensItems ? '' : request?.value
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
