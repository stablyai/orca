import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { botInvitedShares, botShareListOf } from '#shared/bots/sharing/bot-view-only-shares'
import { removeBotShare } from './bot-share-access'
import { withNewOffer } from './team-offers'

/** Takes one person off a bot: their share, devices and open workspace go, their automations pause. */
export async function endBotShare(
  runtime: OrcaRuntimeService,
  botId: string,
  shareId: string
): Promise<Bot> {
  const { records } = runtime.parts.bots
  const { shareRoles } = records
  const saved = records.list().find((bot) => bot.id === botId)
  const ending = saved && botInvitedShares(saved).find((share) => share.shareId === shareId)
  const viewOnly = saved !== undefined && botShareListOf(saved, shareId) === 'viewOnlyShares'
  // View only refused their automations by any linked login, team or not: each pauses, or it would run again.
  const onTeam = viewOnly || isTeamShareId(shareId) || shareRoles.teamOf(botId) !== undefined
  // By hand, or limited by a View only invite, until now: the team offers them the bot afresh, whatever
  // they answered before.
  const offersAfresh = ending?.kind === 'account' ? !isTeamShareId(shareId) : viewOnly
  const accountOnTeam = (): string | undefined =>
    ending?.kind === 'account'
      ? ending.accountId
      : shareRoles.teamOf(botId)?.people.find(({ email }) => email === ending?.email)?.accountId
  if (ending && offersAfresh && shareRoles.teamOf(botId)) {
    await shareRoles.saveTeams(() => {
      const team = shareRoles.teamOf(botId)
      const accountId = accountOnTeam()
      const renewed = accountId ? withNewOffer(team, accountId) : null
      return new Map(renewed ? [[botId, renewed]] : [])
    })
  }
  const bot = await removeBotShare(
    {
      update: (id, edit) => runtime.parts.bots.records.update(id, edit),
      devices: runtime.parts.host.botShareDevices,
      onTeam,
      ...(viewOnly ? { invitedAccountId: accountOnTeam() } : {}),
      automations: {
        list: () => runtime.parts.commands.automations.listForScope().automations,
        pause: async (ids) => {
          const results = await runtime.parts.commands.automations.updateMany(
            ids.map((id) => ({ id, updates: { enabled: false } }))
          )
          for (const result of results) {
            if ('error' in result) {
              console.warn('[bots] could not pause a removed teammate’s automation', {
                botId,
                automationId: result.id
              })
            }
          }
        }
      }
    },
    botId,
    shareId
  )
  await runtime.parts.workspaceRemoval.teammateWorkspaceEnding.endUnshared()
  return bot
}
