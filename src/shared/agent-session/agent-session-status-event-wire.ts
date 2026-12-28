// What `agentSession.subscribeStatus` streams.
import type { AgentSessionConversationName, AgentSessionStatusSummary } from './agent-session-wire'

/** A chat the user closed or moved to Done that its host still lists. Its name travels in
 *  `conversationNames`. */
export type AgentSessionClosedChat = {
  sessionId: string
  workspaceId: string
  agent: AgentSessionStatusSummary['agent']
  createdAt: number
  /** For a Done chat no user close put here, such as an open one: when it was moved to Done. */
  closedAt: number
  /** When the user moved it to Done; absent while it is not. A Done chat may also be open. */
  doneAt?: number
  /** Names a chat that has no conversation name yet. */
  prompt: string
}

/** Retain projections after child eviction; idle remains idle. Tabs decide which chats are open and
 *  `closedChats` which closed or Done ones are listed; status summaries decide neither. */
export type AgentSessionStatusEvent =
  | {
      type: 'snapshot'
      sessions: AgentSessionStatusSummary[]
      namingActiveSessionIds?: string[]
      conversationNames?: AgentSessionConversationName[]
      /** The whole list, replacing what the reader held. Absent on older hosts, scoped readers
       *  and phones. */
      closedChats?: AgentSessionClosedChat[]
    }
  | { type: 'status'; session: AgentSessionStatusSummary }
  /** Changes to `closedChats`. `gone` chats are no longer listed; their status rows are untouched.
   *  Older readers ignore the unknown type. */
  | { type: 'closed-chats'; upsert: AgentSessionClosedChat[]; gone: string[] }
  /** Deleted chats' sessions: readers drop their rows. Older hosts never send it; older readers
   *  ignore the unknown type and keep the rows until they reload. */
  | { type: 'removed'; sessionIds: string[] }
  | { type: 'end' }
