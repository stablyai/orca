import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type {
  AgentSessionChatPlace,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from '../../../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import { RuntimeSubscriptionRegistry } from '../../../../runtime/client/runtime-subscription-registry'
import type { RpcContext } from '../../../../runtime/rpc/core'

/** `agentSession.subscribeStatus` as a desktop or phone reader receives it. */
export async function openStatusStream(connectionId: string, clientKind: 'mobile' | 'runtime') {
  const events: AgentSessionStatusEvent[] = []
  const ctx = {
    runtime: {
      parts: {
        chats: { restoreStructuredAgentSessionTabs: () => undefined },
        events: { subscriptions: new RuntimeSubscriptionRegistry() },
        bots: { records: { list: () => [] } }
      }
    },
    connectionId,
    clientKind,
    clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
  }
  await STRUCTURED_AGENT_SESSION_STATUS_METHODS[0]!.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribeStatus takes null params.
    null as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields this stream reads.
    ctx as unknown as RpcContext,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this stream emits only status events.
    (event) => events.push(event as AgentSessionStatusEvent)
  )
  return events
}

/** Each place the stream sent, in order, whichever frame carried it. */
export const sentChatPlaces = (
  events: readonly AgentSessionStatusEvent[]
): ({ sessionId: string } & AgentSessionChatPlace)[] =>
  events.flatMap((event): ({ sessionId: string } & AgentSessionChatPlace)[] => {
    if (event.type === 'place') {
      return [event]
    }
    if (event.type !== 'snapshot' || !event.chatPlaces) {
      return []
    }
    const { workspaces, positions } = event.chatPlaces
    return (event.conversationNames ?? []).map(({ sessionId }, i) => ({
      sessionId,
      workspaceId: workspaces[positions[i * 2]!] ?? null,
      lastUsedAt: positions[i * 2 + 1]!
    }))
  })
