import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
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
  const ending = records
    .list()
    .find((bot) => bot.id === botId)
    ?.shares?.find((share) => share.shareId === shareId)
  // By hand until now: the team offers them the bot afresh, whatever they answered before.
  if (ending?.kind === 'account' && !isTeamShareId(shareId) && shareRoles.teamOf(botId)) {
    await shareRoles
      .saveTeams(() => {
        const team = withNewOffer(shareRoles.teamOf(botId), ending.accountId)
        return new Map(team ? [[botId, team]] : [])
      })
      .catch((error: unknown) => console.warn('[bots] no new offer for a removed person', error))
  }
  const bot = await removeBotShare(
    {
      update: (id, edit) => runtime.parts.bots.records.update(id, edit),
      devices: runtime.parts.host.botShareDevices,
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
