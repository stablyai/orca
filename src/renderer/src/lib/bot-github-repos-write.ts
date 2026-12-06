// A bot's chosen GitHub repositories, written on its host.
import type { Bot } from '../../../shared/bot-types'
import { stampBotHost } from './bot-catalog-snapshot'
import { beginBotHostUpdate } from './bot-host-refresh'
import { callBotRpc, type BotRef } from './bot-hosts'

/** Limits the bot's GitHub to these repositories (owner/name), or null for every one; its host checks each.
 *  `add`: they join the bot's chosen ones instead, and a bot that hears every repository keeps doing so. */
export async function setBotGitHubRepos(
  target: BotRef,
  repos: readonly string[] | null,
  /** `ifCurrently`: what the asking view showed; the host refuses once the saved choice is otherwise. */
  options: { add?: true; ifCurrently?: 'all' | 'limited' } = {}
): Promise<Bot> {
  const endUpdate = beginBotHostUpdate(target.hostId)
  try {
    const { bot } = await callBotRpc<{ bot: Bot }>(target, 'bots.github.setRepos', {
      botId: target.id,
      repos,
      ...options
    })
    return stampBotHost(target.hostId, bot)
  } finally {
    await endUpdate()
  }
}
