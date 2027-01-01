import type { MobileSessionGroups } from './mobile-session-groups'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import {
  getTerminalRecordsFromSessionTabs,
  type TerminalRecord
} from '../terminal/session/inventory/mobile-terminal-records'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { opensBotItems, storedSessionTabForPane } from './tabs/notification-pane-tab'
import { useNamedChatRead } from './use-named-chat-read'
import { useSessionRouteRequest } from './use-session-route-request'

/** An agent's tab in chat view opens on its chat, never on the terminal under it. */
function opensAsTerminal(tab: MobileSessionTab, chatView: boolean): tab is StoredTerminalTab {
  return (
    tab.type === 'terminal' &&
    typeof tab.terminal === 'string' &&
    !(chatView && (tab.launchAgent || tab.nativeChatIdentity))
  )
}
type StoredTerminalTab = Extract<MobileSessionTab, { type: 'terminal' }> & { terminal: string }

/**
 * A workspace opens on the chat or terminal the stored strip had active, or the one a notification names, when
 * the phone holds a copy of what it showed, until the host's first snapshot picks the tab. While connected, a
 * named chat needs no copy: it is read beside its tabs. Other tabs wait for that snapshot, so the body says
 * connecting or offline.
 */
export function useMobileSessionStoredTab(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'terminalState'
    | 'streams'
    | 'selection'
    | 'nativeChat'
    | 'tabReconciliation'
  >
): void {
  const { hostId, worktreeId } = scope.route
  const connected = scope.connection.connState === 'connected'
  const {
    sessionTabs,
    activeSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    appliedSnapshotMarkerRef,
    setActiveSessionTabId,
    setActiveHandle
  } = scope.tabState
  const { terminalsRef, setTerminals } = scope.terminalState
  const { terminalResume } = scope.streams
  const { terminalLastRows } = scope.tabReconciliation
  const { activeHandleRef, activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  const {
    nativeChatTranscriptIsLocalReadable,
    nativeChatController: { sessionViewReady, isTabChatView }
  } = scope.nativeChat
  const request = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const [openedOnPane] = useState(request !== null)
  const paneKey = opensBotItems(request?.value) ? '' : request?.value
  const opensActiveTab = request === null && !openedOnPane
  useNamedChatRead(scope, paneKey)
  const restoredTabIdRef = useRef<string | null>(null)
  const placedRef = useRef<TerminalRecord[] | null>(null)
  // Layout effect: a chat a newer request replaced is cleared before it can paint.
  useLayoutEffect(() => {
    const awaitsHost = () =>
      appliedSnapshotMarkerRef.current.version === -1 && pendingSelectionRef.current === null
    if (!sessionViewReady || !awaitsHost() || (!paneKey && !opensActiveTab)) {
      return
    }
    const tab = storedSessionTabForPane(sessionTabs, paneKey)
    // The host's own terminal list may land before its tabs.
    const hostListed = () =>
      terminalsRef.current.length > 0 && terminalsRef.current !== placedRef.current
    const show = (next: MobileSessionTab | null): void => {
      const id = next?.id ?? null
      restoredTabIdRef.current = id
      activeSessionTabTypeRef.current = next?.type ?? null
      activeSessionTabIdRef.current = id
      const terminal = next && opensAsTerminal(next, isTabChatView(next.id)) ? next : null
      if (terminal) {
        terminalResume.setShowsLastRows(terminal.terminal, true)
        if (!hostListed()) {
          const records = getTerminalRecordsFromSessionTabs([terminal])
          placedRef.current = records
          terminalsRef.current = records
          setTerminals(records)
        }
      }
      activeHandleRef.current = terminal?.terminal ?? null
      setActiveHandle(activeHandleRef.current)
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
    if (tab && opensAsTerminal(tab, isTabChatView(tab.id))) {
      const { terminal } = tab
      if (
        terminalLastRows.some((rows) => rows.handle === terminal) &&
        (!hostListed() || terminalsRef.current.some((record) => record.handle === terminal))
      ) {
        show(tab)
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
    activeHandleRef,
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
    setActiveHandle,
    setActiveSessionTabId,
    setTerminals,
    terminalLastRows,
    terminalResume,
    terminalsRef,
    worktreeId
  ])
}
