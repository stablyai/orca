// `bots.connection.set`: one Linear workspace, GitHub org or Discord server of a bot, changed in its own
// saved list, so two people's changes both stay. The account behind it is untouched.
import {
  botDiscordServers,
  botLinearWorkspaces,
  botMemberSource,
  type Bot
} from '#shared/bot-types'
import { BotGitHubSchema } from '#shared/bots/core/bot-record-schemas'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BotConnectionSet,
  type BotConnectionChange
} from '#shared/rpc-contract/bots-connector-setup-params'
import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod } from '../../../core'
import { ownerOnly, ownerTakesOffLimitedGitHub } from '../access/caller-gates'

const FAILED = 'Something went wrong. Try again.'
const GITHUB_ANSWER_WAIT_MS = 3_000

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
  const removedInstallationIds = on ? removed.filter((entry) => entry !== id) : [...removed, id]
  // The last org takes GitHub off the bot, as the owner's Remove does.
  if (!on && installations.every((entry) => removedInstallationIds.includes(entry))) {
    return { github: null }
  }
  const github = { ...bot.github, removedInstallationIds }
  if (!BotGitHubSchema.safeParse(github).success) {
    throw new Error(FAILED)
  }
  return { github }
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
    const gitHub = change.source === 'github' ? runtime.connectorGitHubInstallations : null
    await gitHub?.firstAnswer(GITHUB_ANSWER_WAIT_MS)
    const installations = gitHub?.ids() ?? []
    if (change.source === 'github' && installations.length === 0) {
      throw new Error(FAILED)
    }
    const bot = await runtime.bots.update(botId, (saved) => {
      const links = changedLinks(saved, change, installations)
      ownerTakesOffLimitedGitHub(context, saved, links)
      const members = saved.members.filter(
        (member) =>
          botMemberSource(member) !== change.source ||
          (links?.github !== null && member.workspaceId !== change.id)
      )
      return links && { ...links, members }
    })
    return { bot: botShareScopedView(context)?.['bots.list']([bot])[0] ?? bot }
  }
})
