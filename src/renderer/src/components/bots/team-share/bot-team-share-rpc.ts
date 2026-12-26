// The owner's share-list calls, on the host that runs the bot; each answers the bot as changed.
import { publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { beginBotHostUpdate, withNewerSpecialty } from '@/lib/bot-host-refresh'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { Bot } from '../../../../../shared/bot-types'

/** Shown on the host's answer, then the host is re-read. */
async function changeShares<TResult extends { bot: Bot }>(
  target: BotRef,
  method: RpcMethodName,
  params: unknown
): Promise<TResult> {
  const { hostId } = target
  const generation = botHostGeneration(hostId)
  const endUpdate = beginBotHostUpdate(hostId)
  try {
    const answer = await callBotRpc<TResult>(target, method, params)
    if (generation === botHostGeneration(hostId) && answer.bot.id === target.id) {
      publishBots(
        readHostBots(hostId).map((entry) =>
          entry.id === target.id && entry.createdAt === answer.bot.createdAt
            ? withNewerSpecialty(answer.bot, entry)
            : entry
        ),
        undefined,
        hostId
      )
    }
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

/** emailed: false while the email still waits (its hourly limit, or an Orca Cloud without invites). */
export function resendBotTeamShare(
  bot: BotRef,
  shareId: string
): Promise<{ bot: Bot; emailed: boolean }> {
  return changeShares(bot, 'bots.teamShares.resend', { botId: bot.id, shareId })
}
