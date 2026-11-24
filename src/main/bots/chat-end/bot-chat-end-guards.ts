// The producers an end must hold off. While a bot chat is being ended, mail and custody writes refuse
// inside their own transaction and turns refuse at acceptance. Once it has ended, custody writes and
// turns still refuse; a send to it is refused by the send path ("has ended: its chat was closed"),
// and mail written straight to its mailbox is kept unread until the chat is reopened. Custody writes,
// turns, thread links and automation targets naming a chat also refuse while no chat store is open.
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  installChatCustodyGuard,
  type ChatCustodyWrite
} from '../../runtime/orchestration/db/chat-custody-guard'
import { structuredMailboxCustody } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { chatAssigneeSessionId } from '../../runtime/orchestration/workers/lifecycle/chat-assignee'
import { installStructuredAgentSessionTurnGate } from '../../native-chat/agent-session-wire/operations/structured-agent-session-turn-gate'
import {
  CHAT_BEING_ENDED,
  CHAT_ENDED,
  CHAT_END_UNVERIFIABLE,
  anyChatEndFenced,
  botChatTurnRefusal,
  chatEndState,
  isChatEndFenced,
  startChatEnds
} from './bot-chat-end-fence'

/** Only an ended chat refuses for good (reopen first); being ended or unreadable is a retry, as the
 *  turn refusal says. */
export const CHAT_ENDED_CODE = 'chat_ended'
const CHAT_RETRY_CODE = 'agent_session_conflict'

/** Mail is refused here only while an end is in progress. After it, the send path refuses a send to
 *  the ended chat, and mail written straight to its mailbox waits for a reopen. */
function refuseMail(db: OrchestrationDb, mailbox: string): void {
  if (!anyChatEndFenced()) {
    return
  }
  const custody = structuredMailboxCustody(mailbox, db)
  if (typeof custody === 'object' && isChatEndFenced(custody.sessionId)) {
    throw new OrchestrationError(CHAT_RETRY_CODE, CHAT_BEING_ENDED)
  }
}

/** A Dispatch assignee or Run coordinator chat that is being ended, or ended, takes no new work;
 *  nor does any while no chat store is open to tell. */
function refuseCustody(handle: string): void {
  const chat = chatAssigneeSessionId(handle)
  if (!chat) {
    return
  }
  const state = chatEndState(chat)
  if (state !== 'open') {
    const { code, message } = CUSTODY_REFUSAL[state]
    throw new OrchestrationError(code, message)
  }
}

const CUSTODY_REFUSAL = {
  'being-ended': { code: CHAT_RETRY_CODE, message: CHAT_BEING_ENDED },
  ended: { code: CHAT_ENDED_CODE, message: CHAT_ENDED },
  unverifiable: { code: CHAT_RETRY_CODE, message: CHAT_END_UNVERIFIABLE }
} as const

export function botChatCustodyGuard(
  db: OrchestrationDb,
  handle: string,
  write: ChatCustodyWrite
): void {
  if (write === 'mail') {
    refuseMail(db, handle)
  } else {
    refuseCustody(handle)
  }
}

/** Installed when the runtime is constructed, with no end in progress. `servesProfile`: whether the
 *  runtime has a profile, whose saved chats are unknown until its chat store opens. */
export function installBotChatEndGuards(servesProfile: () => boolean = () => false): void {
  startChatEnds(servesProfile)
  installChatCustodyGuard(botChatCustodyGuard)
  installStructuredAgentSessionTurnGate(botChatTurnRefusal)
}
