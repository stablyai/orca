import type { AccountBoundLinks } from '../../orca-profiles/orca-account-service'
import type { BotController } from '../core/bot-controller'
import {
  botCloudLinkOwners,
  botLinkOwners,
  botLocalLinkOwners
} from '../../../shared/bot-link-owners'

/** A bot's connectors belong to the account that made them, so no other account may become the
 * host's account while they exist. Local connectors (Telegram, Feishu/Lark) created before any
 * Orca Cloud sign-in have no owner and do not block first-time sign-in; sign-out stays allowed. */
export function botAccountSwitchBlocker(args: {
  bots: () => Pick<BotController, 'list'> | null
  /** The profile whose bots `bots` lists. */
  profileId: () => string | null
}): AccountBoundLinks {
  return {
    profileId: args.profileId,
    refusal: (nextUserId, profileUserId) => {
      const blocked = (args.bots()?.list() ?? []).filter(
        (bot) =>
          // Cloud links require an account to create, so an unowned one on a signed-out profile
          // is a legacy link from an unknown prior account and stays fail-closed.
          botCloudLinkOwners(bot).some((owner) => (owner ?? profileUserId) !== nextUserId) ||
          // Local connectors can exist before first sign-in (owner === null, profileUserId === null).
          botLocalLinkOwners(bot).some((owner) => {
            const effectiveOwner = owner ?? profileUserId
            return effectiveOwner !== null && effectiveOwner !== nextUserId
          })
      )
      if (blocked.length === 0) {
        return null
      }
      const names = blocked.map((bot) => bot.name).join(', ')
      return `Remove these bots' connectors or move the bots first: ${names}.`
    },
    holders: (profileUserId) => {
      const linked = (args.bots()?.list() ?? []).flatMap((bot) => {
        const owners = botLinkOwners(bot).flatMap((owner) => owner ?? profileUserId ?? [])
        return owners.length > 0 ? [{ name: bot.name, owners }] : []
      })
      return {
        ownerUserIds: [...new Set(linked.flatMap((bot) => bot.owners))],
        botNames: linked.map((bot) => bot.name)
      }
    }
  }
}
