// Whom a bot, and a Member, hears of by name: whatever a bot is told, it may repeat to anyone.
import type { Bot } from '#shared/bot-types'
import { BOT_TEAMMATE_FALLBACK_NAME } from '#shared/bots/chats/bot-home-of'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'

/** The name, unless there is none or it is a mail address, as some accounts have for one. */
export function nameForBot(name: string | null | undefined): string | null {
  const known = name?.trim()
  return known && !known.includes('@') && known !== BOT_TEAMMATE_FALLBACK_NAME ? known : null
}

/** The name as a Member reads it: a role or a handle that starts with "@" is no mail address. */
export function nameForMember(name: string | null | undefined): string | null {
  const shown = name?.trim()
  return shown && shown !== BOT_TEAMMATE_FALLBACK_NAME && !shown.replace(/^@/, '').includes('@')
    ? shown
    : null
}

type Reader = { member?: true } | null | undefined

/** A Member reads nobody's mail address, the owner's Google accounts included. */
export const readsNoAddresses = (reader: Reader): boolean =>
  reader?.member === true && isBotLevelsReleased()

/** The bot as a caller reads its people: one who can't add people reads nobody's mail address. */
export function withNamesFor<T extends Pick<Bot, 'shares'>>(bot: T, reader: Reader): T {
  return readsNoAddresses(reader) && bot.shares
    ? {
        ...bot,
        shares: bot.shares.map((share) =>
          share.kind === 'account'
            ? { ...share, name: nameForMember(share.name) ?? undefined, email: '' }
            : share
        )
      }
    : bot
}

/** The owner's name as `withNamesFor` has everyone else's. */
export const ownerNameFor = (name: string | null, reader: Reader): string | null =>
  readsNoAddresses(reader) ? nameForMember(name) : name

/** Who decided a request, as `by` keeps them: nobody for the owner. */
export function deciderForBot(by: string | null, owner: string): string {
  return nameForBot(by) ?? (by === null ? owner : 'An Admin')
}

/** Who may approve a change to a bot: its owner, then `BotShareRoles.deciders`. */
export function decidersForBot(
  others: readonly { name?: string }[],
  ownerName: string | null,
  said: (name: string) => string = (name) => name
): string[] {
  const spoken = (name: string | null | undefined, otherwise: string): string => {
    const known = nameForBot(name)
    return known ? said(known) : otherwise
  }
  return [
    ...new Set([
      spoken(ownerName, 'your owner'),
      ...others.map(({ name }) => spoken(name, 'an Admin'))
    ])
  ]
}
