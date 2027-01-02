import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botShareOwnLevel, isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { removeBotShare } from './bot-share-access'
import { withNewOffer } from './team-offers'

/** Takes one person off a bot: their share, devices and open workspace go, their automations pause. */
export async function endBotShare(
  runtime: OrcaRuntimeService,
  botId: string,
  shareId: string,
  /** Throws where this caller may not, as the list stands when it is saved. */
  check?: (share: BotShare, shares: readonly BotShare[]) => void
): Promise<Bot> {
  const { records } = runtime.parts.bots
  const { shareRoles } = records
  const sharesNow = () => records.list().find((bot) => bot.id === botId)?.shares ?? []
  const ending = sharesNow().find((share) => share.shareId === shareId)
  if (ending) {
    check?.(ending, sharesNow())
  }
  const offer = records.ownerOffers.of(botId)
  if (ending?.kind === 'account' && offer?.to === ending.accountId) {
    await records.ownerOffers.end(botId, offer.offerId)
  }
  const onTeam = isTeamShareId(shareId) || shareRoles.hasMembers(botId)
  // By hand until now: the team offers them the bot afresh, whatever they answered before.
  if (ending?.kind === 'account' && botShareOwnLevel(ending) && shareRoles.teamOf(botId)) {
    await shareRoles.saveTeams(() => {
      check?.(ending, sharesNow())
      const team = withNewOffer(shareRoles.teamOf(botId), ending.accountId)
      return new Map(team ? [[botId, team]] : [])
    })
  }
  const bot = await removeBotShare(
    {
      update: (id, edit) => runtime.parts.bots.records.update(id, edit),
      devices: runtime.parts.host.botShareDevices,
      onTeam,
      check,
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
