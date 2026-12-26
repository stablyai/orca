import { agentSessionLeaseIsReleased } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { clearChatMovedAway, wasChatMovedAway } from './chat-moved-away'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/**
 * A chat moved back to a host it once left: the chat it was there still claims the conversation,
 * closed since the move. Forget that copy so the arriving one, which carries the conversation's
 * newer turns, can take it. Only a copy at rest that heads exactly this conversation goes; a chat
 * someone reopened here is open, and stays. Returns whether one was forgotten.
 */
export async function forgetChatLeftBehind(
  holderSessionId: string,
  providerSessionId: string
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return false
  }
  const atRestHoldingIt = (): boolean => {
    const record = host.deps.store.getRecord(holderSessionId)
    return (
      record !== undefined &&
      record !== null &&
      agentSessionLeaseIsReleased(record.lease) &&
      record.lastTurn?.state !== 'open' &&
      record.providerHandleChain.at(-1)?.handle.nativeId === providerSessionId
    )
  }
  // Only the copy this host itself sealed and moved away, for this very conversation.
  if (!(await wasChatMovedAway({ sessionId: holderSessionId, providerSessionId }))) {
    return false
  }
  const record = host.deps.store.getRecord(holderSessionId)
  if (!record || !atRestHoldingIt()) {
    console.warn(
      '[chat-move] the chat holding the conversation is not at rest; kept',
      holderSessionId
    )
    return false
  }
  // Its tab may still be loaded here; it runs nothing, so closing it only unloads it.
  if (host.hasSession(holderSessionId)) {
    await host.close(holderSessionId, 'user-close')
  }
  const forgotten = await host.serialize(holderSessionId, async () => {
    if (host.hasSession(holderSessionId) || !atRestHoldingIt()) {
      console.warn('[chat-move] the chat holding the conversation reopened; kept', holderSessionId)
      return false
    }
    const tabShown = host.tabs.isSessionTabVisible(holderSessionId)
    const deleted = await host.deps.store.forgetIdleChat(
      { sessionId: holderSessionId, location: record.location, idleBefore: Date.now() },
      async () => atRestHoldingIt()
    )
    if (deleted === true) {
      if (tabShown) {
        await host.tabs.setSessionTabVisibility(holderSessionId, false).catch(() => undefined)
      }
      host.mutations.removeStatus([{ sessionId: holderSessionId, agent: record.provider }])
    }
    return deleted
  })
  if (forgotten === true) {
    await clearChatMovedAway(holderSessionId).catch(() => undefined)
  } else {
    console.warn('[chat-move] could not forget the chat left behind', holderSessionId, forgotten)
  }
  return forgotten === true
}
