import type { SessionPartyReader } from '../../addressing/session-party-reader'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'

import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'

/** The chat a Dispatch assignee handle names; null for a terminal or a structured worker. */
export function chatAssigneeSessionId(
  assigneeHandle: string | null | undefined
): OrcaSessionId | null {
  return assigneeHandle ? parseOrcaSessionAddress(assigneeHandle) : null
}

export type ChatAssigneeObservation =
  /** `session` is the conversation's live session: its `/clear` successor, if it has one. */
  | { status: 'live'; session: AgentSessionConversationView }
  | { status: 'exited'; reason: string }
  | { status: 'unverifiable'; reason: string }

/** Idle chats remain live; only closed chats exited, while missing or remote records are unverifiable. */
export function observeChatAssignee(
  sessionId: OrcaSessionId,
  db: SessionPartyReader | null | undefined,
  store: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): ChatAssigneeObservation {
  if (!store) {
    return {
      status: 'unverifiable',
      reason: 'The agent-session host is not installed in this runtime generation.'
    }
  }
  const record = store.getRecord(sessionId)
  if (!record) {
    return { status: 'unverifiable', reason: 'No durable record backs this chat.' }
  }
  const reach = structuredSessionMailReach(store, record, db)
  switch (reach.kind) {
    case 'reachable':
      return { status: 'live', session: reach.session }
    case 'other-host':
      return { status: 'unverifiable', reason: 'The chat runs on another host.' }
    case 'unverifiable':
      return {
        status: 'unverifiable',
        reason: `The session continuing this chat after a /clear cannot be verified: ${reach.reason}`
      }
    case 'ended':
      switch (reach.reason) {
        case 'closed':
          return { status: 'exited', reason: 'The chat was closed.' }
        case 'worker-identity-lost':
          // Chats currently have no worker incarnation; unexpected observation still cannot prove exit.
          return {
            status: 'unverifiable',
            reason:
              'The session that continues this chat is a worker whose identity this host lost.'
          }
      }
  }
}
