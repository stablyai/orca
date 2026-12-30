import { useEffect, useState } from 'react'
import { structuredSessionIdFromNotificationPane } from '../../../src/shared/agent-session/view/structured-session-notification-pane'
import { isBotGroupMemberSession } from '../../../src/shared/bots/groups/bot-group-member-session'
import { encodeNativeChatTranscriptIdentity } from '../../../src/shared/native-chat/transcript/messages/native-chat-transcript-retention'
import type { MobileSessionGroups } from './mobile-session-groups'
import { readNamedChat } from './native-chat/agent-session/named-chat-read'
import {
  readStoredChatTranscript,
  structuredChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'

/** Reads the chat this session was opened on beside its tabs, when the phone holds no copy to draw. */
export function useNamedChatRead(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'tabState'>,
  openedOnPane: string | undefined
): void {
  const { hostId, worktreeId } = scope.route
  const { client, connState } = scope.connection
  const { activeSessionTabIdRef, appliedSnapshotMarkerRef } = scope.tabState
  const [sessionId] = useState(() => {
    const named = openedOnPane ? structuredSessionIdFromNotificationPane(openedOnPane) : null
    return named !== null && !isBotGroupMemberSession(named) ? named : null
  })
  useEffect(() => {
    if (!client || connState !== 'connected' || sessionId === null) {
      return
    }
    const source = encodeNativeChatTranscriptIdentity([hostId, worktreeId])
    let current = true
    let drop: (() => void) | undefined
    void readStoredChatTranscript(structuredChatTranscriptIdentity(source, sessionId)).then(
      (held) => {
        // Once a tab is up, its chat reads itself.
        const waits =
          appliedSnapshotMarkerRef.current.version === -1 && activeSessionTabIdRef.current === null
        if (current && held === null && waits) {
          drop = readNamedChat(client, sessionId)
        }
      }
    )
    return () => {
      current = false
      drop?.()
    }
  }, [
    activeSessionTabIdRef,
    appliedSnapshotMarkerRef,
    client,
    connState,
    hostId,
    sessionId,
    worktreeId
  ])
}
