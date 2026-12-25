import type { Bot } from '../../../shared/bot-types'
import type { BotHomeRotation } from '../../../shared/bots/bot-home-rotation'
import { callBotRpc, type BotRef } from './bot-hosts'
import { publishBots, readHostBots } from './bot-catalog-snapshot'
import { beginBotHostUpdate } from './bot-host-refresh'

export async function setBotHomeRotation(
  target: BotRef,
  patch: Partial<BotHomeRotation>
): Promise<void> {
  const end = beginBotHostUpdate(target.hostId)
  try {
    const { bot } = await callBotRpc<{ bot: Bot }>(target, 'bots.homeRotation.set', {
      botId: target.id,
      patch
    })
    publishBots(
      readHostBots(target.hostId).map((entry) =>
        entry.id === target.id ? { ...entry, homeRotation: bot.homeRotation } : entry
      ),
      undefined,
      target.hostId
    )
  } finally {
    await end()
  }
}
