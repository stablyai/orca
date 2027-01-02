// The owner's share-list calls, on the host that runs the bot; each answers the bot as changed.
import { confirmBotFields, publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import type { Bot } from '../../../../../shared/bot-types'

type TeamShareChange =
  | 'bots.teamShares.add'
  | 'bots.teamShares.remove'
  | 'bots.teamShares.resend'
  | 'bots.teamShares.levelsSeen'
  | 'bots.teamShares.setLevel'
  | 'bots.teamShares.askOwner'
  | 'bots.teamShares.endOwnerAsk'

/** "Everyone on the team" on the bot's host; null with no team, and on an older Orca. */
export async function callBotTeamEveryone(
  target: BotRef,
  change: Omit<RpcSendParams<'bots.teamShares.everyone'>, 'botId'>
): Promise<BotTeamEveryoneView | null> {
  const answer = await callBotRpc(target, 'bots.teamShares.everyone', {
    botId: target.id,
    ...change
  })
  return answer.everyone
}

/** Shown on the host's answer, then the host is re-read. */
async function changeShares<Method extends TeamShareChange>(
  target: BotRef,
  method: Method,
  params: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]> {
  const { hostId } = target
  const endUpdate = beginBotHostUpdate(hostId)
  try {
    const answer = await callBotRpc(target, method, params)
    confirmBotFields(target, answer.bot, ['shares'])
    publishBots(
      readHostBots(hostId).map((entry) => (entry.id === target.id ? answer.bot : entry)),
      undefined,
      hostId
    )
    return answer
  } finally {
    await endUpdate()
  }
}

export function addBotTeamShare(bot: BotRef, emails: readonly string[]): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.add', { botId: bot.id, emails })
}

export function removeBotTeamShare(bot: BotRef, shareId: string): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.remove', { botId: bot.id, shareId })
}

export function setBotTeamShareLevel(
  bot: BotRef,
  shareId: string,
  level: BotShareLevel
): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.setLevel', { botId: bot.id, shareId, level })
}

/** emailed: false while the email still waits (its hourly limit, or an Orca Cloud without invites). */
export function resendBotTeamShare(
  bot: BotRef,
  shareId: string,
  emailOnly: boolean
): Promise<{ bot: Bot; emailed: boolean }> {
  return changeShares(bot, 'bots.teamShares.resend', { botId: bot.id, shareId, emailOnly })
}

/** Asks them to be the owner of the bot, in place of the offer `seen`. */
export function askBotOwner(bot: BotRef, shareId: string, seen?: string): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.askOwner', { botId: bot.id, shareId, seen })
}

/** The owner takes that back, or the person asked says no. */
export function endBotOwnerAsk(bot: BotRef, offerId: string): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.endOwnerAsk', { botId: bot.id, offerId })
}

export function markBotLevelsSeen(bot: BotRef): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.levelsSeen', { botId: bot.id })
}
