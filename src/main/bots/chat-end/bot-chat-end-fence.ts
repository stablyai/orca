// While a bot chat is being ended, nothing new may be accepted for it: mail, Dispatch custody, Run
// binding, thread links, automation targets or turns are refused with no effect until the end
// commits (then the durable ended mark refuses them) or is kept (then they flow again).
import { refuseUnclassified } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  conversationRecordReader,
  lineageLiveSession,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

type ChatEnds = {
  fenced: Set<string>
  /** Ends whose write outcome is unknown: fenced until a restart reloads a consistent store. */
  unresolved: Set<string>
}

let ends: ChatEnds = { fenced: new Set(), unresolved: new Set() }
/** Whether the runtime serves a profile, whose saved chats its chat store opens. */
let servesProfile: () => boolean = () => false

/** A runtime's guards start with no end in progress: ends, and any held until restart, are its own. */
export function startChatEnds(runtimeServesProfile: () => boolean): void {
  ends = { fenced: new Set(), unresolved: new Set() }
  servesProfile = runtimeServesProfile
}

export const CHAT_BEING_ENDED = 'This chat is being ended. Try again in a moment.'
export const CHAT_ENDED = 'This chat was ended. Reopen it to continue.'
/** No chat store is open yet (startup) or it failed to open: whether the chat ended can't be read. */
export const CHAT_END_UNVERIFIABLE =
  "This chat's saved state can't be read right now. Try again, or restart Orca if it keeps happening."

export function fenceChatEnd(sessionIds: readonly string[]): void {
  sessionIds.forEach((id) => ends.fenced.add(id))
}

/** Lifts the fence; an end whose outcome is unknown keeps it until restart. */
export function liftChatEndFence(sessionIds: readonly string[]): void {
  sessionIds.forEach((id) => {
    if (!ends.unresolved.has(id)) {
      ends.fenced.delete(id)
    }
  })
}

export function holdChatEndUntilRestart(sessionIds: readonly string[]): void {
  sessionIds.forEach((id) => {
    ends.unresolved.add(id)
    ends.fenced.add(id)
  })
}

export function anyChatEndFenced(): boolean {
  return ends.fenced.size > 0
}

export function isChatEndFenced(sessionId: string): boolean {
  return ends.fenced.size > 0 && ends.fenced.has(sessionId)
}

export function isChatEndUnresolved(sessionId: string): boolean {
  return ends.unresolved.size > 0 && ends.unresolved.has(sessionId)
}

/** The store an end's guards read ended marks and /clear lineage from: the chat host's, or before
 *  any host is built (as after a restart), the one startup opens. Null while neither is open. */
function chatEndStore(): AgentSessionRecordStore | null {
  return getStructuredAgentSessionHost()?.deps.store ?? peekOpenedAgentSessionRecordStore()
}

/** The chat store's records, read the same way: null while no store is open. */
export function chatEndRecords(): AgentSessionRecordReader | null {
  const store = chatEndStore()
  return store ? conversationRecordReader(store) : null
}

/** `unverifiable`: the runtime serves a profile whose chat store isn't open yet (startup, before the
 *  first window) or failed to open, so an ended chat can't be told apart; writes fail closed. A
 *  runtime that serves no profile has no saved chat to have ended. */
export type ChatEndState = 'open' | 'being-ended' | 'ended' | 'unverifiable'

/** Whether a chat takes new work, judged across its /clear lineage: an end marks the session that
 *  runs it now, while a write may still name an earlier one. */
export function chatEndState(sessionId: string): ChatEndState {
  const store = chatEndStore()
  const records = chatEndRecords()
  const live = records ? lineageLiveSession(records, sessionId) : null
  const ids = live && live.sessionId !== sessionId ? [sessionId, live.sessionId] : [sessionId]
  if (ids.some(isChatEndFenced)) {
    return 'being-ended'
  }
  if (!store) {
    return servesProfile() ? 'unverifiable' : 'open'
  }
  return ids.some((id) => store.isSessionEnded(id)) ? 'ended' : 'open'
}

/** The turn gate, also read by thread links and automation targets: refuse a chat being ended or
 *  unreadable (retry), or ended (reopen first). */
export function botChatTurnRefusal(sessionId: string): AgentSessionWireRefusal | null {
  switch (chatEndState(sessionId)) {
    case 'being-ended':
      return refuseUnclassified('agent_session_conflict', CHAT_BEING_ENDED)
    case 'unverifiable':
      return refuseUnclassified('agent_session_conflict', CHAT_END_UNVERIFIABLE)
    case 'ended':
      return refuseUnclassified('agent_session_operation_invalid', CHAT_ENDED)
    case 'open':
      return null
  }
}
