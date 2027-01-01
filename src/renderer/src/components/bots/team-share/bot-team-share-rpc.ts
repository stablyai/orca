// The owner's share-list calls, on the host that runs the bot; each answers the bot as changed.
import { publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { BotSharePagePart } from '#shared/bots/sharing/bot-share-page'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import type { Bot } from '../../../../../shared/bot-types'

type TeamShareChange =
  | 'bots.teamShares.add'
  | 'bots.teamShares.addViewOnly'
  | 'bots.teamShares.setPage'
  | 'bots.teamShares.remove'
  | 'bots.teamShares.resend'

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

/** A method of its own, so a host too old for View only refuses it rather than giving full access. */
export function addBotViewOnlyShare(bot: BotRef, emails: readonly string[]): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.addViewOnly', { botId: bot.id, emails })
}

/** Adds a part to the page view-only people open, or takes it off. */
export function setBotSharePagePart(
  bot: BotRef,
  part: BotSharePagePart,
  shown: boolean
): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.setPage', { botId: bot.id, part, shown })
}

export function removeBotTeamShare(bot: BotRef, shareId: string): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.remove', { botId: bot.id, shareId })
}

/** emailed: false while the email still waits (its hourly limit, or an Orca Cloud without invites). */
export function resendBotTeamShare(
  bot: BotRef,
  shareId: string,
  emailOnly: boolean
): Promise<{ bot: Bot; emailed: boolean }> {
  return changeShares(bot, 'bots.teamShares.resend', { botId: bot.id, shareId, emailOnly })
}
