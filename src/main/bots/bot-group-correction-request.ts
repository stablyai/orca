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
  | { kind: 'move'; subject: CorrectionReferenceInput; target: CorrectionReferenceInput }
  | { kind: 'split'; subject: CorrectionReferenceInput }
  | { kind: 'takeover'; member: string; target: CorrectionReferenceInput }
  | CorrectionQuestion

export type CorrectionQuestion = { kind: 'clarify'; question: string }
type CorrectionReferenceInput = { name: string; operationId?: string; quoted: boolean }
export type CorrectionReference = { message: BotGroupMessage; operationId?: string }

export function clarify(question: string): CorrectionQuestion {
  return { kind: 'clarify', question }
}

export async function readCorrectionRequest(
  text: string,
  botName: string
): Promise<CorrectionRequest> {
  const prose = blankBotGroupReplyReferences(await blankBotGroupMarkdown(text))
  const quotes: string[] = []
  const command = prose.includes('\uE000')
    ? ''
    : blankBotGroupReportQuotes(
        prose,
        (contents) => `\uE000${quotes.push(contents) - 1}\uE000`
      ).trim()
  const unquote = (value: string) =>
    value.replace(/\uE000(\d+)\uE000/g, (_, index: string) => quotes[Number(index)])
  const reference = (value: string): CorrectionReferenceInput => {
    const turn = /^(.+?) on turn (\S+)$/i.exec(value.trim())
    const name = turn?.[1] ?? value.trim()
    return { name: unquote(name), operationId: turn?.[2], quoted: name.includes('\uE000') }
  }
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
    return { kind: 'move', subject: reference(move[1]), target: reference(move[2]) }
  }
  const split = /^split (.+?) into (?:a )?(?:new|standalone) topic$/i.exec(request)
  if (split) {
    return { kind: 'split', subject: reference(split[1]) }
  }
  const takeover = /^(?:have (.+?) |ask (.+?) to )take over (.+)$/i.exec(request)
  if (takeover) {
    return {
      kind: 'takeover',
      member: unquote(takeover[1] ?? takeover[2]),
      target: reference(takeover[3])
    }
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
  { name, operationId, quoted }: CorrectionReferenceInput,
  history: () => readonly BotGroupMessage[]
): CorrectionReference | null {
  const explicitId = quoted ? undefined : /^message(?:\s+id)?[: ]+(\S+)$/i.exec(name)?.[1]
  const reply = owner.ownerInput?.replyTo
  if (!quoted && /^(?:the )?previous message$/i.test(name)) {
    const [message] = store.roomMessages(owner.groupId, owner.threadId, 1, owner.sequence)
    return message ? { message, operationId } : null
  }
  const deictic = !quoted && /^(?:this|that|it)(?: (?:message|topic))?$/i.test(name)
  const replyTarget = deictic && reply?.kind === 'attach' ? reply : undefined
  const id = explicitId ?? replyTarget?.messageId ?? name
  const exact = quoted ? null : store.message(id)
  if (exact || explicitId || replyTarget) {
    if (!exact || !sameBotGroupRoom(owner, exact) || exact.sequence >= owner.sequence) {
      throw new Error('The referenced message must be an earlier message in this room.')
    }
    return { message: exact, operationId: operationId ?? replyTarget?.operationId }
  }
  if (deictic) {
    return null
  }
  const title = topicTitle(name)
  const matches = history().filter(
    (candidate) =>
      !displayParent(store, candidate) &&
      title &&
      topicTitle(candidate.text.split('\n')[0]) === title
  )
  return matches.length === 1 ? { message: matches[0], operationId } : null
}
