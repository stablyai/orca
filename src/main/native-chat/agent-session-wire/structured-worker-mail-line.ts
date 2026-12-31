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
  // The content ranges, noted when the mail was put together, are the worker's; all else is Orca's.
  const { text } = block
  const lines: string[] = []
  const theirs: string[] = []
  let orca = ''
  let at = 0
  for (const { messageId, content, ownerSourced } of messages) {
    const type =
      content && /\((\w+)\) \u2500+\n[^\n]*$/.exec(text.slice(at, content.subject[0]))?.[1]
    // A question stays whole: it is open work.
    if (!content || ownerSourced || !type || type === 'question') {
      return null
    }
    const { subject, body: words, payload } = content
    orca += text.slice(at, subject[0]) + messageId
    at = subject[1]
    for (const range of [words, payload]) {
      if (range) {
        orca += `${text.slice(at, range[0])}(in orca_mail)`
        at = range[1]
      }
    }
    const said = [subject, words, payload].map((range) => (range ? text.slice(...range) : ''))
    theirs.push([messageId, ...said].filter(Boolean).join('\n'))
    const outcome = type === 'worker_done' && payload && outcomeOf(text.slice(...payload))
    const short = [...said[0]!.replace(/[\s\p{C}]+/gu, ' ')].slice(0, SUBJECT_MAX).join('')
    lines.push(
      `${messageId} (${[type, outcome].filter(Boolean).join(' ')}): ${JSON.stringify(short)}`
    )
  }
  orca += text.slice(at)
  const read = `${chatOrcaCli(sessionId)} orchestration inbox --id <id> --full`
  const first = `[Orca: mail from your workers, whole in orca_mail. If you have not handled one and its text is not there, you have not read it yet; read it with: ${read}]`
  // Where the answer goes, Orca's last line, names a chat others can title: it stays in the message.
  const place = /\n\[Orca: .*$/.exec(orca)?.[0] ?? ''
  return {
    words: {
      ...body,
      blocks: [{ type: 'text', text: [first, ...lines].join('\n') + place }, ...others]
    },
    mail: {
      id: messages[0]!.messageId,
      text: theirs.join('\n\n'),
      orca: orca.slice(0, orca.length - place.length)
    }
  }
}
