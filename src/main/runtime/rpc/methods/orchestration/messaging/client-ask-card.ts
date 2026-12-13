// The card a send to an agent on a paired computer leaves in the asking chat: the same bot-request
// card bot-to-bot requests leave, naming that computer, its outcome read from this Orca's own record.
import { writeInChat } from '../../../../../bots/bot-chat-status-line'
import { isBotRequestPurpose } from '../../../../../bots/bot-request-policy'
import { isBotAnswer } from '../../../../../bots/bot-group-remote-answers'
import { parseBotAddress } from '../../../../../../shared/bot-roster'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  botRequestCardBody,
  type BotRequestCard,
  type BotRequestCardReading
} from '../../../../../../shared/bots/bot-request-card'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'

/** Writes the card once the send settles: a chat's question or handoff only, never a terminal's. */
export function clientAskCard(args: {
  asker: string
  to: string
  type: string | undefined
  subject: string
  client: { installationId: string; computer: string }
  /** That computer's agents as its latest pull named them, so the card names the agent `--to` meant. */
  bots?: readonly { id: string; name: string }[]
}): {
  write: (fields: Pick<BotRequestCard, 'messageId' | 'refusal'>) => void
  refused: (error: unknown) => void
} {
  const sessionId = parseOrcaSessionAddress(args.asker)
  const address = parseBotAddress(args.to)
  const bot = address ? clientBotNamed(args.bots ?? [], address) : undefined
  const write = (fields: Pick<BotRequestCard, 'messageId' | 'refusal'>): void => {
    if (!sessionId || !address || !isBotRequestPurpose(args.type) || args.type === 'status') {
      return
    }
    const card: BotRequestCard = {
      toBotId: sliceAtCodeUnitLimit(bot?.id ?? address, 200),
      toBotName: sliceAtCodeUnitLimit(bot?.name ?? address, 200),
      purpose: args.type,
      subject: sliceAtCodeUnitLimit(args.subject, 300),
      client: {
        installationId: args.client.installationId,
        computer: sliceAtCodeUnitLimit(args.client.computer, 200)
      },
      ...fields
    }
    writeInChat(sessionId, botRequestCardBody(card), 'bot-request')
  }
  return {
    write,
    refused: (error) => {
      if (error instanceof OrchestrationError) {
        write({ refusal: error.code })
      }
    }
  }
}

// `--to bot:<x>` names an agent by id or by name, as the agent's `@` token or roster gave it.
function clientBotNamed(
  bots: readonly { id: string; name: string }[],
  address: string
): { id: string; name: string } | undefined {
  const wanted = address.toLowerCase()
  return (
    bots.find((bot) => bot.id === address) ??
    bots.find((bot) => bot.name.trim().toLowerCase() === wanted)
  )
}

// The answering agent's name as its own computer wrote it on the answer.
function answerSenderName(payload: string | null): string | null {
  try {
    const from: unknown = payload ? JSON.parse(payload)?.botAnswer?.from : null
    return typeof from === 'string' && from.trim() ? sliceAtCodeUnitLimit(from.trim(), 200) : null
  } catch {
    return null
  }
}

/** How an ask to a paired computer's agent stands here: declined on that computer's notice, answered
 *  by its agent's answer, or not answered when its question settled without one (an unpair or
 *  re-pair notice, shown as the answer is). A handoff, which awaits no answer, takes its first reply. */
export function readClientAskOutcome(
  db: OrchestrationDb,
  messageId: string
): BotRequestCardReading {
  const replies = db.db
    .prepare('SELECT id, body, payload FROM messages WHERE thread_id = ? ORDER BY rowid')
    .all(messageId)
    .map((row) => ({
      id: String(row.id),
      body: String(row.body),
      payload: typeof row.payload === 'string' ? row.payload : null
    }))
  const question = db.db
    .prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?')
    .get(messageId)
  const mailIds = replies.map((reply) => reply.id)
  const named = replies.findLast((reply) => isBotAnswer(reply, messageId))
  const botName = named ? answerSenderName(named.payload) : null
  const reading = (outcome: BotRequestCardReading['outcome'], answer?: string) => ({
    outcome,
    answer: answer ?? null,
    mailIds,
    chatId: null,
    ...(botName ? { botName } : {})
  })
  const declined = replies.find((reply) => reply.id === `${messageId}_declined`)
  if (declined) {
    return reading('dropped', declined.body)
  }
  const unpaired = replies.find((reply) => reply.id === `${messageId}_unpaired`)
  if (unpaired) {
    return reading('unanswered', unpaired.body)
  }
  // The newest answer: a result can follow the acceptance.
  const answer = question
    ? replies.findLast((reply) => isBotAnswer(reply, messageId))
    : replies.at(-1)
  if (answer) {
    return reading('answered', answer.body)
  }
  return question && question.awaiting !== 1
    ? reading('unanswered', replies.at(-1)?.body)
    : reading(null)
}
