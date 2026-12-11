import type { BotGroupMessage } from '../../shared/bots/bot-group'
import {
  botGroupDisplayParent,
  sameBotGroupRoom
} from '../../shared/bots/bot-group-display-placement'
import { blankBotGroupReplyReferences } from '../../shared/bots/bot-group-mentions'
import { botGroupReportId } from '../../shared/bots/bot-group-report'
import { blankBotGroupMarkdown } from './bot-group-mention-handoffs'
import { blankBotGroupReportQuotes } from './bot-group-report-recipients'
import type { BotGroupStore } from './bot-group-store'

export type CorrectionRequest =
  | { kind: 'move'; subject: string; target: string }
  | { kind: 'split'; subject: string }
  | { kind: 'takeover'; member: string; target: string }
  | CorrectionQuestion

export type CorrectionQuestion = { kind: 'clarify'; question: string }

export function clarify(question: string): CorrectionQuestion {
  return { kind: 'clarify', question }
}

export async function readCorrectionRequest(
  text: string,
  botName: string
): Promise<CorrectionRequest> {
  const command = blankBotGroupReportQuotes(
    blankBotGroupReplyReferences(await blankBotGroupMarkdown(text))
  ).trim()
  const address = `@${botName}`
  const request = (
    command.toLowerCase().startsWith(`${address.toLowerCase()} `) ||
    command.toLowerCase().startsWith(`${address.toLowerCase()},`)
      ? command.slice(address.length).replace(/^,?\s*/, '')
      : command
  )
    .replace(/^please\s+/i, '')
    .replace(/[.!]\s*$/, '')
  const move = /^move (.+?) under (.+)$/i.exec(request)
  if (move) {
    return { kind: 'move', subject: move[1], target: move[2] }
  }
  const split = /^split (.+?) into (?:a )?(?:new|standalone) topic$/i.exec(request)
  if (split) {
    return { kind: 'split', subject: split[1] }
  }
  const takeover = /^(?:have (.+?) |ask (.+?) to )take over (.+)$/i.exec(request)
  if (takeover) {
    return { kind: 'takeover', member: takeover[1] ?? takeover[2], target: takeover[3] }
  }
  if (/^move (?:that|this)(?: message)?$/i.test(request)) {
    return clarify('Which message should I move, and which topic should it go under?')
  }
  throw new Error(
    'The active owner message must directly ask to move, split, or hand over a topic.'
  )
}

function topicTitle(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/^the\s+/, '')
    .replace(/\s+topic\s*$/, '')
    .replace(/[.!?]$/, '')
}

export function displayParent(store: BotGroupStore, message: BotGroupMessage) {
  return botGroupDisplayParent(
    message,
    (operationId) =>
      store.message(botGroupReportId(operationId)) ?? store.operationMessage(operationId)
  )
}

export function resolveCorrectionReference(
  store: BotGroupStore,
  owner: BotGroupMessage,
  history: readonly BotGroupMessage[],
  reference: string
): { message: BotGroupMessage; operationId?: string } | null {
  const raw = reference.trim()
  const turn = /^(.+?) on turn (\S+)$/i.exec(raw)
  const name = turn?.[1] ?? raw
  const explicitId = /^message(?:\s+id)?[: ]+(\S+)$/i.exec(name)?.[1]
  const reply = owner.ownerInput?.replyTo
  if (/^(?:the )?previous message$/i.test(name)) {
    const message = history.at(-1)
    return message ? { message, operationId: turn?.[2] } : null
  }
  const deictic = /^(?:this|that|it)(?: (?:message|topic))?$/i.test(name)
  const replyTarget = deictic && reply?.kind === 'attach' ? reply : undefined
  const id = explicitId ?? replyTarget?.messageId ?? name
  const exact = store.message(id)
  if (exact || explicitId || replyTarget) {
    if (!exact || !sameBotGroupRoom(owner, exact) || exact.sequence >= owner.sequence) {
      throw new Error('The referenced message must be an earlier message in this room.')
    }
    return { message: exact, operationId: turn?.[2] ?? replyTarget?.operationId }
  }
  if (deictic) {
    return null
  }
  const title = topicTitle(name)
  const matches = history.filter(
    (candidate) =>
      !displayParent(store, candidate) &&
      title &&
      topicTitle(candidate.text.split('\n')[0]) === title
  )
  return matches.length === 1 ? { message: matches[0], operationId: turn?.[2] } : null
}
