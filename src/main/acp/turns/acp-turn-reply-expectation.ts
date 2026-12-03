import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { PromptRequest } from '../generated/acp-protocol.generated'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'

/** Status mail, and an automation run no event started, may end with no chat reply (NO_REPLY). A
 *  person's message, a question, a handoff, a Task or an event's run keep the agent's reply check. */
function expectsReply(body: AgentJournalMessageItem): boolean {
  if (orchestrationMailNotice(body.from)?.replyExpected === false) {
    return false
  }
  return !(body.origin === 'automation-run' && body.automationRun && !body.automationRun.event)
}

export function acpTurnSend(
  body: AgentJournalMessageItem,
  send: Omit<AcpTurnSend, 'replyExpected'>
): AcpTurnSend {
  return expectsReply(body) ? send : { ...send, replyExpected: false }
}

/** The prompt's `_meta`: the dialect's prompt identity, and its quiet-turn marker when the turn may
 *  end without a reply. */
export function acpTurnPromptMeta(
  dialect: AcpDialect | undefined,
  send: AcpTurnSend,
  identity: { promptId: string; requestId: string } | undefined
): PromptRequest['_meta'] {
  const quiet = send.replyExpected === false ? dialect?.quietTurnMeta : undefined
  return identity || quiet ? { ...identity, ...quiet } : undefined
}
