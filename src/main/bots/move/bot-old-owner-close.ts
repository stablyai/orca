// What Orca holds for the old owner of a bot, closed as the bot gets a new one: only what is recorded as this
// bot's. What belongs to the whole computer stays, as for anybody at it: the accounts in Settings, `gh`, git,
// Claude, Codex and other programs. Each part is safe to repeat, and one that fails is tried again before the
// bot goes to work.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forgetLocalChatApps } from '../../runtime/agent-session/bots/bot-removal'
import { signBotOutOfComposio } from '../../runtime/rpc/methods/bots/composio/bots-composio'
import { removeAllBotTools } from '../../runtime/rpc/methods/bots/tools/bots-tools'
import type { Bot } from '#shared/bot-types'
import type { BotOldOwner } from '#shared/bots/move/bot-move'
import { imessageConnectorOn } from '../../imessage/imessage-switch'
import { refreshSharedHosts } from '../shared-with-me/runtime-environment-shared-hosts'
import { ghLoginNow } from '../connectors/bot-local-sign-ins'

export async function closeForOldOwner(
  runtime: OrcaRuntimeService,
  botId: string,
  { orgId, orgName = '', to }: Pick<BotOldOwner, 'orgId' | 'orgName' | 'to'>
): Promise<void> {
  const { bots } = runtime.parts
  const bot = bots.records.list().find(({ id }) => id === botId)
  if (!bot) {
    return
  }
  const past = bot.pastOwners?.at(-1)
  if (past && past.gh === undefined) {
    // Theirs as long as it is this one (BotGitHubRuntime).
    const gh = await ghLoginNow()
    const pastOwners = [...bot.pastOwners!.slice(0, -1), { ...past, gh }]
    await bots.records.update(botId, () => ({ pastOwners }))
  }
  // They load after this may run.
  const isLoading = imessageConnectorOn() && !bots.imessageHost
  if (isLoading || (bot.pluginAccounts?.length && !bots.chatAppHostLifecycle)) {
    throw new Error('The chat apps of a bot are not ready yet.')
  }
  await forgetLocalChatApps(bots, botId)
  if ((await bots.imessageHost?.card())?.botId === botId) {
    await bots.imessageHost!.setup({ action: 'disconnect', botId })
  }
  await removeAllBotTools(runtime, bot)
  await signBotOutOfComposio(runtime, botId)
  // The new owner chooses anew what the bot may use, and has no share of their own bot.
  await bots.records.update(botId, ({ shares }) => ({
    google: false,
    googleAccounts: [],
    hostMcpServers: false,
    telegramBots: [],
    larkApps: [],
    ...(shares
      ? { shares: shares.filter((share) => share.kind !== 'account' || share.accountId !== to) }
      : {})
  }))
  await shareWithTeam(runtime, botId, { orgId, ownerId: to }, orgName)
  // What was read of its apps, and of an invite to it, was from before.
  bots.notifyBotsChanged({ botIds: [botId] })
  refreshSharedHosts()
}

/** What is saved for a bot that went to somebody else's computer. Safe to repeat. */
export async function closeForDeparted(runtime: OrcaRuntimeService, bot: Bot): Promise<void> {
  await forgetLocalChatApps(runtime.parts.bots, bot.id)
  await removeAllBotTools(runtime, bot)
  await signBotOutOfComposio(runtime, bot.id)
}

/** It stays the team's. */
async function shareWithTeam(
  runtime: OrcaRuntimeService,
  botId: string,
  seen: { orgId: string; ownerId: string },
  teamName: string
): Promise<void> {
  const { botTeamEveryone, records } = runtime.parts.bots
  const { shareRoles } = records
  const team = shareRoles.teamOf(botId)
  if (!botTeamEveryone || !shareRoles.readable()) {
    throw new Error('The team of a bot is not known yet.')
  }
  if (team?.orgId !== seen.orgId) {
    if (team) {
      await shareRoles.saveTeams(new Map([[botId, null]]))
    }
    await botTeamEveryone.set(botId, seen, true, teamName)
  } else if (team.ownerId !== seen.ownerId) {
    // Under the same key, so nobody has to accept the bot again.
    const { notOnItSince: _since, ...rest } = team
    const people = team.people.filter(({ accountId }) => accountId !== seen.ownerId)
    await shareRoles.saveTeams(new Map([[botId, { ...rest, ownerId: seen.ownerId, people }]]))
  }
}
