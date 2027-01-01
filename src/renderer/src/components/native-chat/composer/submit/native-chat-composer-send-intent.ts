import type { StructuredAgentSessionSendRequest } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'

/** How one send goes: `alternate` does the other thing than the follow-up setting; `interrupt` ends
 *  the running turn for it. */
export type NativeChatComposerSendIntent = Pick<
  StructuredAgentSessionSendRequest,
  'alternate' | 'interrupt'
>
