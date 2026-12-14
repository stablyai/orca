import { useEffect } from 'react'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  noteChatTranscript,
  storedStructuredCopy
} from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { cachedHostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'

/** Keeps the phone's copy of a live structured chat, with whether the host sent every agent's rows.
 *  The copy is written when a turn settles, on hidden and when the chat closes; never per frame. */
export function useNoteStructuredChatTranscript(
  client: RpcClient | null,
  /** The chat's identity while its live read is ready; null otherwise. */
  liveSessionKey: string | null,
  state: StructuredAgentSessionState
): void {
  useEffect(() => {
    if (liveSessionKey) {
      const isLive = () => client?.getState() === 'connected'
      const allAgentRows =
        !!client && cachedHostSubscribeCapabilities(client)?.subagentRows === true
      noteChatTranscript(liveSessionKey, state, isLive, (at) =>
        storedStructuredCopy(state, at, allAgentRows)
      )
    }
  }, [client, liveSessionKey, state])
}
