// "Everyone on the team": the one place that works out who should have a bot now, by hand and through
// the team, and with which role. BotTeamEveryone applies the difference.
import type { BotShareOrigin, TeamRole } from '#shared/bots/sharing/bot-share-role'
import { BOT_MAX_SHARES, type BotShare } from '#shared/bots/sharing/bot-team-shares'

/** `email` as a share stores it. */
export type TeamPerson = { accountId: string; email: string; name?: string; role: TeamRole }

/** Everybody on the team but the bot's owner; `off`: nobody through a team; `paused`: as they are, waiting. */
export type TeamNow = { orgId: string; people: readonly TeamPerson[] } | 'off' | 'paused'

export type WantedShares = {
  shares: BotShare[]
  /** What each share comes from; one with none is by hand. */
  origins: Map<string, BotShareOrigin>
  /** People of the team there is no room for. */
  leftOut: number
}

const ROLE_ORDER: Record<TeamRole, number> = { owner: 0, admin: 1, member: 2 }

export function wantedShares(
  current: readonly BotShare[],
  originOf: (shareId: string) => BotShareOrigin | undefined,
  team: TeamNow,
  mint: () => { shareId: string; addedAt: number }
): WantedShares {
  const origins = new Map<string, BotShareOrigin>()
  if (team === 'paused') {
    for (const { shareId } of current) {
      const origin = originOf(shareId)
      if (origin) {
        origins.set(shareId, { ...origin, paused: true })
      }
    }
    return { shares: [...current], origins, leftOut: 0 }
  }
  const { orgId, people } = team === 'off' ? { orgId: '', people: [] } : team
  const accounts = new Set(people.map((person) => person.accountId))
  const byHand = ({ shareId }: BotShare) => originOf(shareId)?.byHandBefore ?? !originOf(shareId)
  const shares = current.filter(
    (share) => byHand(share) || (share.kind === 'account' && accounts.has(share.accountId))
  )
  let leftOut = 0
  for (const person of people.toSorted((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])) {
    const { role, ...account } = person
    let at = shares.findIndex(
      (share) => share.kind === 'account' && share.accountId === person.accountId
    )
    if (at === -1) {
      // Invited by hand, not signed in to it yet.
      at = shares.findIndex((share) => share.kind === 'invite' && share.email === person.email)
    }
    const theirs = shares[at]
    if (!theirs && shares.length >= BOT_MAX_SHARES) {
      leftOut++
      continue
    }
    const share: BotShare =
      theirs?.kind === 'account'
        ? theirs
        : {
            kind: 'account',
            ...account,
            ...(theirs ? { shareId: theirs.shareId, addedAt: theirs.addedAt } : mint())
          }
    shares.splice(theirs ? at : shares.length, 1, share)
    origins.set(share.shareId, {
      from: 'team',
      orgId,
      role,
      ...(theirs && byHand(theirs) ? { byHandBefore: true } : {})
    })
  }
  return { shares, origins, leftOut }
}
