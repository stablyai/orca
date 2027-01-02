// Whom a bot hears of by name: whatever it is told, it may repeat to anyone.
import { BOT_TEAMMATE_FALLBACK_NAME } from '#shared/bots/chats/bot-home-of'
import type { BotTeam } from '#shared/bots/sharing/bot-share-role'

/** The name, unless there is none or it is a mail address, as some accounts have for one. */
export function nameForBot(name: string | null | undefined): string | null {
  const known = name?.trim()
  return known && !known.includes('@') && known !== BOT_TEAMMATE_FALLBACK_NAME ? known : null
}

/** Who decided a request, as `by` keeps them: nobody for the owner. */
export function deciderForBot(by: string | null, owner: string): string {
  return nameForBot(by) ?? (by === null ? owner : 'An Admin')
}

/** Who may approve a change to a bot: its owner, then the team's owners and admins. */
export function decidersForBot(
  team: Pick<BotTeam, 'ownerId' | 'people'> | undefined,
  ownerName: string | null,
  said: (name: string) => string = (name) => name
): string[] {
  const spoken = (name: string | null | undefined, otherwise: string): string => {
    const known = nameForBot(name)
    return known ? said(known) : otherwise
  }
  const admins = (team?.people ?? []).filter(
    ({ role, accountId }) => role !== 'member' && accountId !== team?.ownerId
  )
  return [
    ...new Set([
      spoken(ownerName, 'your owner'),
      ...admins.map(({ name }) => spoken(name, 'an Admin'))
    ])
  ]
}
