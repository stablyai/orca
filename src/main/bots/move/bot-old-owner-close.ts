// What Orca holds for the old owner of the bots on this computer, closed as somebody else takes them over. Only
// what is Orca's: `gh`, git, Claude, Codex and other programs stay signed in, as for anybody at this computer.
// Each part is safe to repeat, and one that fails is tried again before the bot goes to work.
import { disconnectBitbucket } from '../../bitbucket/credential-connection'
import { resolveGoogleConnect } from '../../google/google-connect-slot'
import { disconnect as disconnectJira } from '../../jira/client'
import { disconnect as disconnectLinear } from '../../linear/accounts/linear-account-client'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forgetLocalChatApps } from '../../runtime/agent-session/bots/bot-removal'
import { composioBotsOf } from '../../runtime/rpc/methods/bots/composio/bots-composio'
import { signOutBotTools } from '../../runtime/rpc/methods/bots/tools/bots-tools'
import type { BotOldOwner } from '#shared/bots/move/bot-move'
import { endBotShare } from '../team-share/end-bot-share'

/** Who connected these isn't kept, so it goes by when: until the new owner said yes. */
export async function closeForOldOwner(
  runtime: OrcaRuntimeService,
  { at }: Pick<BotOldOwner, 'at'>
): Promise<void> {
  const google = await resolveGoogleConnect()
  for (const account of (await google?.accounts()) ?? []) {
    if (account.connectedAt <= at) {
      await google!.disconnect(account.email, false)
    }
  }
  await disconnectLinear()
  await disconnectJira()
  await disconnectBitbucket()
  const composio = composioBotsOf(runtime)
  if ((await composio.keyState()) !== 'none') {
    await composio.removeKey()
  }
}

/** `account`: the new owner's, who is signed in here. */
export async function closeBotForOldOwner(
  runtime: OrcaRuntimeService,
  botId: string,
  { orgId }: Pick<BotOldOwner, 'orgId'>,
  account: string
): Promise<void> {
  const { bots } = runtime.parts
  const bot = bots.records.list().find(({ id }) => id === botId)
  if (!bot) {
    return
  }
  await forgetLocalChatApps(bots, botId)
  if ((await bots.imessageHost?.card())?.botId === botId) {
    await bots.imessageHost!.setup({ action: 'disconnect', botId })
  }
  await signOutBotTools(runtime, bot)
  // The new owner chooses anew what the bot may use of theirs.
  await bots.records.update(botId, () => ({
    google: false,
    googleAccounts: [],
    hostMcpServers: false,
    telegramBots: [],
    larkApps: []
  }))
  const own = bot.shares?.find((share) => share.kind === 'account' && share.accountId === account)
  if (own) {
    await endBotShare(runtime, botId, own.shareId)
  }
  await shareWithTeam(runtime, botId, { orgId, ownerId: account })
}

/** It stays the team's: on none, it would work with this computer's own GitHub sign-in. */
async function shareWithTeam(
  runtime: OrcaRuntimeService,
  botId: string,
  seen: { orgId: string; ownerId: string }
): Promise<void> {
  const { botTeamEveryone, records } = runtime.parts.bots
  const { shareRoles } = records
  const team = shareRoles.teamOf(botId)
  if (!botTeamEveryone || !shareRoles.readable()) {
    throw new Error('The team of a bot is not known yet.')
  }
  if (!team) {
    await botTeamEveryone.set(botId, seen, true)
  } else if (team.orgId === seen.orgId && team.ownerId !== seen.ownerId) {
    // Under the same key, so nobody has to accept the bot again.
    const { notOnItSince: _since, ...rest } = team
    await shareRoles.saveTeams(new Map([[botId, { ...rest, ownerId: seen.ownerId }]]))
  }
}
