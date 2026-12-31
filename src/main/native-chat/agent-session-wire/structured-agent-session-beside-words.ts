import {
  type AgentMessageSource,
  orchestrationMailNotice
} from '#shared/agent-session/journal/agent-session-message-source'
import type {
  AgentJournalMessageItem,
  OutgoingAgentMessage
} from '#shared/agent-session/journal/agent-session-journal-types'
import { chatOrcaCli } from '../../runtime/orchestration/workers/launch/orchestration-cli-command'
import type { StructuredAgentSessionTurnContextPlan } from './structured-agent-session-turn-context'

type Beside = NonNullable<OutgoingAgentMessage['beside']>

const fromOwnWorkers = (from: AgentMessageSource | undefined): boolean =>
  from?.senders.every((sender) => sender.relation === 'worker') === true

/** A worker's mail as the line that stays with the agent, and the whole of it beside; null for any
 *  other message, whose words are someone's request. */
function workerMail(sessionId: string, body: AgentJournalMessageItem) {
  const notice = orchestrationMailNotice(body.from)
  const [block, ...others] = body.blocks
  if (!notice?.messages.length || !fromOwnWorkers(body.from) || block?.type !== 'text') {
    return null
  }
  const lines: string[] = []
  for (const { messageId, content, ownerSourced } of notice.messages) {
    if (!content || ownerSourced) {
      return null
    }
    const type = /\((\w+)\) \u2500+\n[^\n]*$/.exec(block.text.slice(0, content.subject[0]))?.[1]
    // A question stays whole: it is open work.
    if (!type || type === 'question') {
      return null
    }
    const outcome =
      content.payload && /"outcome":"(\w+)"/.exec(block.text.slice(...content.payload))?.[1]
    const kind = [type, outcome].filter(Boolean).join(' ')
    lines.push(`${messageId} (${kind}): ${block.text.slice(...content.subject)}`)
  }
  const again = `${chatOrcaCli(sessionId)} orchestration inbox --id <id> --full`
  const line = `[Orca: mail from your workers. The whole text is in orca_mail; to read one again later: ${again}]`
  return {
    words: {
      ...body,
      blocks: [{ type: 'text' as const, text: [line, ...lines].join('\n') }, ...others]
    },
    mail: { id: notice.messages[0]!.messageId, text: block.text }
  }
}

/** A message with what Orca adds to it taken out: for an agent that keeps each message it was sent,
 *  even once its context is compacted. Null when there is nothing to take out. */
export function besideWords(
  sessionId: string,
  sent: AgentJournalMessageItem,
  plan: Pick<StructuredAgentSessionTurnContextPlan, 'text' | 'apart'> | null
): { words: AgentJournalMessageItem; text: string; beside: Omit<Beside, 'blocks'> } | null {
  const mailed = workerMail(sessionId, sent)
  const { soul, notes, rest = plan?.text ?? '' } = { ...plan?.apart }
  return mailed || soul || notes
    ? { words: mailed?.words ?? sent, text: rest, beside: { soul, notes, mail: mailed?.mail } }
    : null
}
