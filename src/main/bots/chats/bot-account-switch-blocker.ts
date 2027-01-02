import type { AccountBoundLinks } from '../../orca-profiles/orca-account-service'
import type { BotController } from '../core/bot-controller'
import { botLinkOwners } from '#shared/bot-link-owners'
import { resolveGoogleConnect } from '../../google/google-connect-slot'

/** A bot's Slack, Discord, Teams, Linear and GitHub links belong to the account that made them, so no
 * other account may become the host's account while they exist. Sign-out stays allowed. */
export function botAccountSwitchBlocker(args: {
  bots: () => (Pick<BotController, 'list'> & Partial<Pick<BotController, 'oldOwners'>>) | null
  /** The profile whose bots `bots` lists. */
  profileId: () => string | null
}): AccountBoundLinks {
  // None that was handed over, or is by this sign-in.
  const atWork = (nextUserId?: string) => {
    const bots = args.bots()
    return (bots?.list() ?? []).filter(({ id }) => !bots?.oldOwners?.letsIn(id, nextUserId))
  }
  return {
    profileId: args.profileId,
    refusal: (nextUserId, profileUserId) => {
      const blocked = atWork(nextUserId).filter((bot) =>
        botLinkOwners(bot).some((owner) => (owner ?? profileUserId) !== nextUserId)
      )
      if (blocked.length === 0) {
        return null
      }
      const names = blocked.map((bot) => bot.name).join(', ')
      return `Remove these bots' connectors or move the bots first: ${names}.`
    },
    holders: (profileUserId) => {
      const linked = atWork().flatMap((bot) => {
        const owners = botLinkOwners(bot).flatMap((owner) => owner ?? profileUserId ?? [])
        return owners.length > 0 ? [{ name: bot.name, owners }] : []
      })
      return {
        ownerUserIds: [...new Set(linked.flatMap((bot) => bot.owners))],
        botNames: linked.map((bot) => bot.name)
      }
    },
    takeOver: {
      bots: () => atWork().map(({ id, name }) => ({ id, name })),
      google: googleOnThisHost,
      begin: async (...yes) => {
        const owners = args.bots()?.oldOwners
        if (!owners) {
          throw new Error('runtime_unavailable')
        }
        return await owners.begin(...yes)
      }
    }
  }
}

/** Orca knows an account's address, not who connected it. */
async function googleOnThisHost(
  ownerEmail: string | undefined
): Promise<'theirs' | 'some' | undefined> {
  const connect = await resolveGoogleConnect().catch(() => null)
  const accounts = (await connect?.accounts().catch(() => null)) ?? []
  const owner = ownerEmail?.toLowerCase()
  return accounts.length === 0
    ? undefined
    : accounts.length === 1 && accounts[0]!.email.toLowerCase() === owner
      ? 'theirs'
      : 'some'
}
