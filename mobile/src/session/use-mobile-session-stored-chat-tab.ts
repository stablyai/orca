import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { activeSessionTabOf } from './tabs/active-session-tab'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { useOwnsShellRequest } from './session-shell-request'
import { BRIDGE_STORE_VERB } from '../mobile-web-shell/bridge/native-capabilities/bridge-store-verb'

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
    appliedSnapshotMarkerRef,
    setActiveSessionTabId
  } = scope.tabState
  const { activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  const {
    nativeChatTranscriptIsLocalReadable,
    nativeChatController: { sessionViewReady, isTabChatView }
  } = scope.nativeChat
  // A notification or agent-row tap names its own pane (use-notification-pane-navigation), which wins.
  const client = usePageBridgeClient()
  const ownsShellRequest = useOwnsShellRequest()
  const urlPaneKey = firstParam(useLocalSearchParams<{ paneKey?: string | string[] }>().paneKey)
  const [opensPane] = useState(
    () =>
      (ownsShellRequest && Boolean(client.getShellSession()?.route?.params?.paneKey)) ||
      Boolean(urlPaneKey)
  )
  const storedActiveTab =
    activeSessionTabId === null && sessionViewReady && !opensPane
      ? activeSessionTabOf(sessionTabs)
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
        setActiveSessionTabId(storedChatTabId)
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = (): void => {
      if (!current || !storedChat) {
        return
      }
      const held = peekStoredChatTranscript(storedChat)
      if (held === undefined) {
        void readStoredChatTranscript(storedChat).then((value) => {
          if (!current) {
            return
          }
          if (value) {
            open(value)
            return
          }
          // A finished miss is null and is not retried. Unread stays undefined.
          if (peekStoredChatTranscript(storedChat) !== undefined) {
            open(null)
            return
          }
          // An older shell never gets the store grant. Stop instead of polling forever.
          const session = client.getShellSession()
          if (session && !session.grants.native.includes(BRIDGE_STORE_VERB)) {
            return
          }
          timer = setTimeout(attempt, 50)
        })
        return
      }
      open(held)
    }
    attempt()
    return () => {
      current = false
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }, [
    activeSessionTabIdRef,
    activeSessionTabTypeRef,
    appliedSnapshotMarkerRef,
    pendingSelectionRef,
    setActiveSessionTabId,
    client,
    storedChat,
    storedChatTabId,
    storedChatTabType
  ])
}
