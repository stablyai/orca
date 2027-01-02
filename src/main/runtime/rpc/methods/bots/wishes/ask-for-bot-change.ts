// A bot's own `orca bot change`: Orca, not the bot, reads who wrote the turn and so whether it needs a yes.
import type * as z from 'zod'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  actsForOwner,
  askedBy,
  distinctAskers,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'
import type { BotWishAsked } from '#shared/bots/wishes/bot-wish'
import type { BotWishesAsk } from '#shared/rpc-contract/bots-wishes-params'
import { requireStructuredHost } from '../../../../../bots/chats/bot-chat-session'
import { hostOwnerName } from '../../../../../bots/team-share/bot-share-scoped-view'
import { decidersForBot, nameForBot } from '../../../../../bots/team-share/name-for-bot'
import { teammateOf } from '../../../../../bots/turns/bot-turn-audience'
import { turnsWorkIsFor } from '../../../../../bots/turns/bot-turn-for'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { readBotWriteTurn } from '../access/write-turn'

/** What is kept of who asked goes to the bot with the answer, so a stand-in for a name is left out. */
function asBotHears(one: BotRequestAsker): BotRequestAsker {
  if (one.kind !== 'person' || nameForBot(one.name)) {
    return one
  }
  const { name: _name, ...unnamed } = one
  return unnamed
}

export async function askForBotChange(
  { requestId, old, next, ...params }: z.output<typeof BotWishesAsk>,
  {
    runtime,
    orchestrationCaller,
    pairedDeviceId
  }: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'pairedDeviceId'>
): Promise<BotWishAsked> {
  // Only the chat Orca verified, never one the call names.
  const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
  const chatId =
    sessionId && isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  const runningTurn = async () =>
    sessionId
      ? (await (await requireStructuredHost(runtime)).currentWork(sessionId))?.activeTurn()?.item
          .itemId
      : undefined
  const running = await runningTurn()
  const read = await readBotWriteTurn(runtime, sessionId, pairedDeviceId)
  const { dispatchBriefs } = runtime.parts.orchestration.getOrchestrationDb()
  if (!read || !chatId || dispatchBriefs.workerChatStamp(chatId) !== null) {
    throw new InvalidArgumentError(
      'Only a bot can ask for this, from the chat it was asked in. In a worker, report the change back instead.'
    )
  }
  const { bot, turn, inConversation } = read
  // Once the turn it was called in has ended, the newest one may be somebody else's.
  const itsTurn =
    running !== undefined && turn.turnItemId === running && (await runningTurn()) === running
  const { botSessions, botWishes, records } = runtime.parts.bots
  const { shareRoles } = records
  const wrote = (itsTurn && turn.wrote) || []
  const atStart = botSessions.writerLines.membersAtStart(sessionId ?? chatId)
  const mayChange = (one: BotRequestAsker): boolean => {
    if (one.kind === 'person' && one.relayed) {
      return false
    }
    const accountId = teammateOf(one, true)?.accountId
    return (
      actsForOwner([one]) ||
      (accountId !== undefined &&
        !atStart.has(accountId) &&
        shareRoles.accessOf({ botId: bot.id, accountId }) === 'full')
    )
  }
  const nobodyAsks = atStart.size === 0 && !shareRoles.mayHaveMembers(bot.id)
  const allMay = turn.onlyPeopleWrote === true && wrote.length > 0 && wrote.every(mayChange)
  if (!requestId && (nobodyAsks || allMay)) {
    return { kind: 'allowed' }
  }
  const lines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const words = {
    ...params,
    botId: bot.id,
    chatId,
    edits: [{ old: lines(old), next: lines(next) }]
  }
  // Outside Orca the bot may repeat it to anyone, so it names nobody else.
  const approvers = inConversation
    ? []
    : decidersForBot(shareRoles.deciders(bot.id), hostOwnerName())
  if (requestId) {
    const id = await botWishes.reword(requestId, words)
    return { kind: 'asked', id, again: false, approvers }
  }
  // Whoever joined the turn wants it as well.
  const people: BotRequestAsker[] = itsTurn
    ? distinctAskers([...turnsWorkIsFor(turn), ...wrote.map(askedBy)]).map(asBotHears)
    : [{ kind: 'unknown' }]
  const wantIt = turn.onlyPeopleWrote ? wrote.filter((one) => !mayChange(one)) : people
  const names = wantIt.flatMap((one) => (one.kind === 'person' && nameForBot(one.name)) || [])
  const made = await botWishes.make({
    ...words,
    askedBy: [...new Set(names)].join(', ') || null,
    people
  })
  return { kind: 'asked', ...made, approvers }
}
