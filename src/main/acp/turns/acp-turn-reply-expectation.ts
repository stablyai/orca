import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import { readAutomationRunMessage } from '../../../shared/automations/automation-run-message'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { PromptRequest } from '../generated/acp-protocol.generated'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'

/** Status mail, and a recurring automation's scheduled run, may end with no chat reply (NO_REPLY).
 *  A person's message, a question, a handoff, a Task, anything answering a connector thread, a wait,
 *  a reminder, Run now and an event's run keep the agent's reply check. */
function expectsReply(body: AgentJournalMessageItem): boolean {
  if (body.from?.senders.some((sender) => sender.toConversation)) {
    return true
  }
  if (orchestrationMailNotice(body.from)?.replyExpected === false) {
    return false
  }
  const run =
    body.origin === 'automation-run' ? readAutomationRunMessage(body.automationRun) : undefined
  return !(run?.trigger === 'scheduled' && !run.event && !run.wait && !run.toConversation)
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
