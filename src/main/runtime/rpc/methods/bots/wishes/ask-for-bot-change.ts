// A bot's own `orca bot change`: Orca, not the bot, reads who wrote the turn and so whether it needs a yes.
import type * as z from 'zod'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { actsForOwner, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotWishAsked } from '#shared/bots/wishes/bot-wish'
import type { BotWishesAsk } from '#shared/rpc-contract/bots-wishes-params'
import { hostOwnerName } from '../../../../../bots/team-share/bot-share-scoped-view'
import { teammateOf } from '../../../../../bots/turns/bot-turn-audience'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { readBotWriteTurn } from '../access/write-turn'

const UNKNOWN: readonly BotRequestAsker[] = [{ kind: 'unknown' }]

export async function askForBotChange(
  { callerSessionId, requestId, old, next, ...params }: z.output<typeof BotWishesAsk>,
  { runtime, pairedDeviceId }: Pick<RpcContext, 'runtime' | 'pairedDeviceId'>
): Promise<BotWishAsked> {
  const read = await readBotWriteTurn(runtime, callerSessionId, pairedDeviceId)
  if (!read) {
    throw new InvalidArgumentError(
      'Only a bot can ask for this, from the chat it was asked in. In a worker, report the change back instead.'
    )
  }
  const { bot, turn, inConversation } = read
  const { botWishes, records } = runtime.parts.bots
  const { shareRoles } = records
  const wrote = turn.wrote?.length ? turn.wrote : UNKNOWN
  const mayChange = (one: BotRequestAsker): boolean => {
    const accountId = teammateOf(one)?.accountId
    return (
      actsForOwner([one]) ||
      (accountId !== undefined &&
        !(one.kind === 'person' && one.relayed) &&
        shareRoles.accessOf({ botId: bot.id, accountId }) === 'full')
    )
  }
  const noTeam = shareRoles.readable() && !shareRoles.teamOf(bot.id)
  if (!requestId && (noTeam || wrote.every(mayChange))) {
    return { kind: 'allowed' }
  }
  const lines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const words = {
    ...params,
    botId: bot.id,
    chatId: isOrcaSessionId(callerSessionId)
      ? canonicalOrcaSessionId(callerSessionId)
      : callerSessionId,
    edits: [{ old: lines(old), next: lines(next) }]
  }
  // Outside Orca the bot may repeat it to anyone, so it names nobody else.
  const approvers = inConversation ? [] : shareRoles.adminNames(bot.id, hostOwnerName())
  if (requestId) {
    await botWishes.reword(requestId, words)
    return { kind: 'asked', id: requestId, again: false, approvers }
  }
  const names = wrote.flatMap((one) => {
    const name = one.kind === 'person' && !mayChange(one) ? one.name?.trim() : undefined
    return name && !name.includes('@') ? [name] : []
  })
  const made = await botWishes.make({
    ...words,
    askedBy: [...new Set(names)].join(', ') || null,
    people: [...(turn.isFor?.people ?? turn.askers)]
  })
  return { kind: 'asked', ...made, approvers }
}
