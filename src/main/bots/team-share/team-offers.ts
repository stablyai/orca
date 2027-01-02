// Whom of a team a bot is still offered to. Nobody is copied from the team's list: a person gets a share
// of their own only when they answer; until then Orca Cloud is told of the one they would get.
import { createHash, randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import {
  botShareOwnLevel,
  teamShareIdPrefix,
  type BotTeam,
  type TeamRole
} from '#shared/bots/sharing/bot-share-role'
import {
  BOT_MAX_SHARES,
  botShareJoined,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'

type TeamPerson = BotTeam['people'][number]

/** The key is the entry's, so an id from an earlier time the switch was on gives nothing. */
export function teamShareId(team: BotTeam, accountId: string): string {
  const offer = team.people.find((person) => person.accountId === accountId)?.offer ?? ''
  const hash = createHash('sha256').update(`${accountId}\0${offer}`).digest('base64url')
  return `${teamShareIdPrefix(team.key)}${hash}`
}

/** The team with a new offer for that person; null when they are not on it. */
export function withNewOffer(team: BotTeam | undefined, accountId: string): BotTeam | null {
  return team?.people.some((person) => person.accountId === accountId)
    ? {
        ...team,
        people: team.people.map((person) =>
          person.accountId === accountId ? { ...person, offer: randomUUID() } : person
        )
      }
    : null
}

/** For somebody who declined and is asked again: never the id they declined. */
export function renewedTeamShareId(team: BotTeam | undefined, accountId: string): string {
  if (!team?.people.some((person) => person.accountId === accountId)) {
    throw new Error('This bot can’t be shared with them through the team right now.')
  }
  return `${teamShareId(team, accountId)}-${randomUUID()}`
}

/** The shares the team's people without one get by answering, and how many there is no room for beside
 *  those already on the list. */
export function offeredTeamShares(
  shares: readonly BotShare[],
  team: BotTeam
): { offered: BotAccountShare[]; leftOut: number } {
  const accounts = new Set(shares.map((share) => share.kind === 'account' && share.accountId))
  const invited = new Set(shares.map((share) => share.kind === 'invite' && share.email))
  const waiting = team.people.flatMap(({ accountId, email, name }): BotAccountShare[] =>
    !email || accounts.has(accountId) || invited.has(email)
      ? []
      : [
          {
            kind: 'account',
            shareId: teamShareId(team, accountId),
            accountId,
            email,
            ...(name ? { name } : {}),
            teamGaveFull: false,
            addedAt: team.readAt
          }
        ]
  )
  const offered = waiting.slice(0, Math.max(0, BOT_MAX_SHARES - shares.length))
  return { offered, leftOut: waiting.length - offered.length }
}

/** The list with who had full access through the team, as its saved list has them, settled for good; null
 *  where it already is. */
export function withTeamAccessSettled(
  shares: readonly BotShare[],
  team: BotTeam
): BotShare[] | null {
  const isOpen = (share: BotShare) =>
    share.kind === 'account' && !botShareOwnLevel(share) && share.teamGaveFull === undefined
  const gaveFull = (share: BotAccountShare) =>
    botShareJoined(share) &&
    share.shareId.startsWith(teamShareIdPrefix(team.key)) &&
    team.people.some(({ accountId, role }) => accountId === share.accountId && role !== 'member')
  return shares.some(isOpen)
    ? shares.map((share) =>
        share.kind === 'account' && isOpen(share)
          ? { ...share, teamGaveFull: gaveFull(share) }
          : share
      )
    : null
}

/** The team Orca Cloud is told everyone of has the bot: none while nobody new gets it through one, such
 *  as while another account is signed in here. */
export function toldTeamOf(
  roles: { offeringTeam: (botId: string) => BotTeam | undefined },
  botId: string
): string | undefined {
  return roles.offeringTeam(botId)?.orgId
}

/** The bots with the people of their team who have not answered yet, as Orca Cloud is told of them;
 *  without a team to offer them to, not even who has a share but has not accepted it. */
export function withTeamOffers(
  bots: readonly Bot[],
  teamOf: (botId: string) => BotTeam | undefined
): Bot[] {
  return bots.map((bot) => {
    const team = teamOf(bot.id)
    const shares = bot.shares ?? []
    if (team) {
      return { ...bot, shares: [...shares, ...offeredTeamShares(shares, team).offered] }
    }
    const told = shares.filter(
      (share) => !!botShareOwnLevel(share) || (share.kind === 'account' && botShareJoined(share))
    )
    return told.length < shares.length ? { ...bot, shares: told } : bot
  })
}

const ROLE_ORDER: Record<TeamRole, number> = { owner: 0, admin: 1, member: 2 }

/** The new list in the old one's order, so whoever has a place among the 50 keeps it; newcomers after,
 *  owners and admins first. */
export function teamInOrder(
  before: readonly TeamPerson[],
  now: readonly TeamPerson[]
): TeamPerson[] {
  const place = new Map(before.map((person, index) => [person.accountId, index]))
  const offerOf = (person: TeamPerson) =>
    before[place.get(person.accountId) ?? -1]?.offer ?? randomUUID()
  const placeOf = (person: TeamPerson) => place.get(person.accountId) ?? before.length
  return now
    .toSorted(
      (a, b) =>
        placeOf(a) - placeOf(b) ||
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        (a.accountId < b.accountId ? -1 : 1)
    )
    .map((person) => ({ ...person, offer: offerOf(person) }))
}
