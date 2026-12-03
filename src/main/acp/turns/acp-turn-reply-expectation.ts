import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import { readAutomationRunMessage } from '../../../shared/automations/automation-run-message'
import { isConversationReport } from '../../external-conversations/external-conversation-turn-opener'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { PromptRequest } from '../generated/acp-protocol.generated'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'

/** Whether the turn's final message is delivered to someone as an answer, as Orca's own note
 *  says: a connector thread's ask (`isConversationReport`), another bot's answer to pass on, a
 *  person's message, a Task, a wait or reminder, Run now or an event's run. Agent and item mail
 *  otherwise stay in Orca, answered by reply or item comment, and a recurring scheduled run that
 *  found nothing ends with NO_REPLY by the bot preamble's rule. */
function expectsReply(body: AgentJournalMessageItem): boolean {
  if (isConversationReport(body)) {
    return true
  }
  const notice = orchestrationMailNotice(body.from)
  if (notice) {
    return notice.replyExpected !== false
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
