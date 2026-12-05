// A bot's chosen GitHub repositories, written on its host.
import type { Bot } from '../../../shared/bot-types'
import { stampBotHost } from './bot-catalog-snapshot'
import { beginBotHostUpdate } from './bot-host-refresh'
import { callBotRpc, type BotRef } from './bot-hosts'

/** Limits the bot's GitHub to these repositories (owner/name), or null for every one; its host checks each. */
export async function setBotGitHubRepos(
  target: BotRef,
  repos: readonly string[] | null
): Promise<Bot> {
  const endUpdate = beginBotHostUpdate(target.hostId)
  try {
    const { bot } = await callBotRpc<{ bot: Bot }>(target, 'bots.github.setRepos', {
      botId: target.id,
      repos
    })
    return stampBotHost(target.hostId, bot)
  } finally {
    await endUpdate()
  }
}
