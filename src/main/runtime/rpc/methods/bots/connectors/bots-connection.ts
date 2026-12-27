// `bots.connection.set`: one Linear workspace, GitHub org or Discord server of a bot, changed in its own
// saved list, so two people's changes both stay. The account behind it is untouched.
import {
  botDiscordServers,
  botLinearWorkspaces,
  botMemberSource,
  type Bot
} from '#shared/bot-types'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BotConnectionSet,
  type BotConnectionChange
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod } from '../../../core'
import { ownerOnly } from '../access/caller-gates'

/** The links after the change; null when the bot isn't there, or is already as asked. */
function changedLinks(
  bot: Bot,
  { source, id, on }: BotConnectionChange,
  installations: readonly string[]
): BotHostUpdates | null {
  if (source === 'linear') {
    const all = botLinearWorkspaces(bot)
    const linearWorkspaces = all.filter((link) => link.workspaceId !== id)
    return linearWorkspaces.length < all.length ? { linearWorkspaces } : null
  }
  if (source === 'discord') {
    const all = botDiscordServers(bot)
    const discordServers = all.filter((link) => link.guildId !== id)
    return discordServers.length < all.length ? { discordServers } : null
  }
  const removed = bot.github?.removedInstallationIds ?? []
  if (!bot.github || removed.includes(id) !== on || (!on && !installations.includes(id))) {
    return null
  }
  // Off its last org too, GitHub stays on the bot, so any of them can be put back.
  const removedInstallationIds = on ? removed.filter((entry) => entry !== id) : [...removed, id]
  return { github: { ...bot.github, removedInstallationIds } }
}

export const BOT_CONNECTION_SET = defineMethod({
  name: 'bots.connection.set',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: BotConnectionSet,
  handler: async ({ botId, ...change }, context) => {
    ownerOnly(context, 'Only a person changes where a bot is connected, in Orca.')
    const { runtime } = context
    const installations = runtime.connectorGitHubInstallations?.ids() ?? []
    const bot = await runtime.bots.update(botId, (saved) => {
      const links = changedLinks(saved, change, installations)
      const members = saved.members.filter(
        (member) => botMemberSource(member) !== change.source || member.workspaceId !== change.id
      )
      return links && { ...links, members }
    })
    return { bot: botShareScopedView(context)?.['bots.list']([bot])[0] ?? bot }
  }
})
