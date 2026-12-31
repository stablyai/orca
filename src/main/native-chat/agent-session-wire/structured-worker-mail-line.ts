import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type {
  AgentJournalMessageItem,
  OutgoingAgentMessage
} from '#shared/agent-session/journal/agent-session-journal-types'
import { chatOrcaCli } from '../../runtime/orchestration/workers/launch/orchestration-cli-command'

const SUBJECT_MAX = 120
const OUTCOMES: readonly unknown[] = ['succeeded', 'failed']

function outcomeOf(payload: string): string | undefined {
  try {
    const outcome = JSON.parse(payload)?.outcome
    return OUTCOMES.includes(outcome) ? outcome : undefined
  } catch {
    return undefined
  }
}

/** Mail from the chat's own workers as one line each, and its text apart: for an agent that keeps
 *  every message whole, even once its context is compacted. Null for any other message, whose words
 *  are someone's request. */
export function workerMailLine(
  sessionId: string,
  body: AgentJournalMessageItem
): {
  words: AgentJournalMessageItem
  mail: NonNullable<OutgoingAgentMessage['beside']>['mail']
} | null {
  const messages = orchestrationMailNotice(body.from)?.messages ?? []
  const senders = body.from?.senders ?? []
  const [block, ...others] = body.blocks
  if (
    block?.type !== 'text' ||
    !messages.length ||
    !senders.length ||
    senders.some((sender) => sender.relation !== 'worker')
  ) {
    return null
  }
  const lines: string[] = []
  let end = 0
  for (const { messageId, content, ownerSourced } of messages) {
    const header = content && block.text.slice(0, content.subject[0])
    const type = header && /\((\w+)\) \u2500+\n[^\n]*$/.exec(header)?.[1]
    // A question stays whole: it is open work.
    if (!content || ownerSourced || !type || type === 'question') {
      return null
    }
    const outcome =
      type === 'worker_done' && content.payload && outcomeOf(block.text.slice(...content.payload))
    const subject = block.text.slice(...content.subject).replace(/[\s\p{C}]+/gu, ' ')
    const short = [...subject].slice(0, SUBJECT_MAX).join('')
    lines.push(`${messageId} (${[type, outcome].filter(Boolean).join(' ')}): "${short}"`)
    end = Math.max(end, (content.payload ?? content.body ?? content.subject)[1])
  }
  // Orca's own words follow the last mail's closing line: how to answer mail, and where answers go.
  const close = /\n\u2500{60}(?=\n|$)/u.exec(block.text.slice(end))
  if (!close) {
    return null
  }
  const mailEnd = end + close.index + close[0].length
  const orca = block.text.slice(mailEnd).split('\n').filter(Boolean)
  const isRule = (line: string): boolean => line.startsWith('[Agent mail. ')
  const read = `${chatOrcaCli(sessionId)} orchestration inbox --id <id> --full`
  const first = `[Orca: mail from your workers, whole in orca_mail. If you have not handled one and its text is not there, you have not read it yet; read it with: ${read}]`
  const text = [first, ...lines, ...orca.filter((line) => !isRule(line))].join('\n')
  return {
    words: { ...body, blocks: [{ type: 'text', text }, ...others] },
    mail: {
      id: messages[0]!.messageId,
      text: block.text.slice(0, mailEnd),
      rule: orca.filter(isRule).join('\n')
    }
  }
}
