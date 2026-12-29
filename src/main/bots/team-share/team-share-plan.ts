// "Everyone on the team": who gets a bot from the team's list, worked out on each read of it.
import { isDeepStrictEqual } from 'node:util'
import type { BotShareOrigin, TeamRole } from '#shared/bots/sharing/bot-share-role'
import { BOT_MAX_SHARES, type BotShare } from '#shared/bots/sharing/bot-team-shares'

/** `email` as a share stores it. */
export type TeamPerson = { accountId: string; email: string; name?: string; role: TeamRole }

export type TeamSharePlan = {
  /** To save before `shares`, so nobody has more than their role for a moment. */
  origins: Record<string, BotShareOrigin>
  /** The list with the team's people on it; the same list when nobody joins. */
  shares: readonly BotShare[]
  /** On the list from the team alone and not in the team any more. */
  remove: string[]
  /** Added by hand first, and not in the team any more: they keep the share without a role. */
  release: string[]
  leftOut: number
}

const ROLE_ORDER: Record<TeamRole, number> = { owner: 0, admin: 1, member: 2 }

/** What a read of the team changes. `team` is everybody on it but the bot's owner. */
export function planTeamShares(
  current: readonly BotShare[],
  team: readonly TeamPerson[],
  orgId: string,
  originOf: (shareId: string) => BotShareOrigin | undefined,
  mint: (accountId: string) => { shareId: string; addedAt: number }
): TeamSharePlan {
  const accounts = new Set(team.map((person) => person.accountId))
  const gone = current.filter(
    (share) =>
      originOf(share.shareId) && !(share.kind === 'account' && accounts.has(share.accountId))
  )
  const release = gone.filter((share) => originOf(share.shareId)?.byHandBefore)
  const remove = gone.filter((share) => !release.includes(share))
  const plan: TeamSharePlan = {
    origins: {},
    shares: current,
    remove: remove.map((share) => share.shareId),
    release: release.map((share) => share.shareId),
    leftOut: 0
  }
  let shares = current.filter((share) => !remove.includes(share))
  for (const person of team.toSorted((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])) {
    const theirs =
      shares.find((share) => share.kind === 'account' && share.accountId === person.accountId) ??
      shares.find((share) => share.kind === 'invite' && share.email === person.email)
    if (!theirs && shares.length >= BOT_MAX_SHARES) {
      plan.leftOut++
      continue
    }
    const was = theirs && originOf(theirs.shareId)
    const { shareId, addedAt } = theirs ?? mint(person.accountId)
    const origin: BotShareOrigin = {
      from: 'team',
      orgId,
      role: person.role,
      ...(theirs && (!was || was.byHandBefore) ? { byHandBefore: true } : {})
    }
    if (!isDeepStrictEqual(was, origin)) {
      plan.origins[shareId] = origin
    }
    if (theirs?.kind === 'account') {
      continue
    }
    const share: BotShare = {
      kind: 'account',
      shareId,
      accountId: person.accountId,
      ...(person.name ? { name: person.name } : {}),
      email: person.email,
      addedAt
    }
    shares = theirs ? shares.map((entry) => (entry === theirs ? share : entry)) : [...shares, share]
    plan.shares = shares
  }
  return plan
}
