// The quiet marker is an allowlist: a wrong marker hides a missed reply, a missing one only leaves a warning.
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { reportsToConversation, type Lineage } from '../senders/agent-message-relation'
import type { MailSourceMessage } from './structured-mail-sender-evidence'

/** A bot answer's own word on whether it stays in Orca; undefined for other mail, false if unreadable. */
function answerStaysInOrca({ payload }: MailSourceMessage): boolean | undefined {
  try {
    const parsed: unknown = payload ? JSON.parse(payload) : null
    return typeof parsed === 'object' && parsed !== null && 'botAnswer' in parsed
      ? 'answerStaysInOrca' in parsed && parsed.answerStaysInOrca === true
      : undefined
  } catch {
    return false
  }
}

/** Whether the reader's final message for this mail surely reaches no one. A group room shows it,
 *  and a thread gets it for its own workers' mail; `lineage` is how the sender relates to the reader. */
export function mailNeedsNoReply(
  message: MailSourceMessage,
  sessionId: string | undefined,
  lineage: Lineage | undefined
): boolean {
  if (isBotGroupMemberSession(sessionId) || (lineage && reportsToConversation(lineage))) {
    return false
  }
  const stays = answerStaysInOrca(message)
  if (stays !== undefined) {
    return stays
  }
  switch (message.type) {
    case 'status':
    case 'heartbeat':
      // On a thread it may answer, or end, something the reader asked for someone.
      return !message.thread_id
    case 'question':
    case 'handoff':
      return true
    case 'worker_done':
    case 'escalation':
      return lineage?.relation === 'worker'
    case 'dispatch':
    case 'merge_ready':
    case 'decision_gate':
      return false
  }
}
