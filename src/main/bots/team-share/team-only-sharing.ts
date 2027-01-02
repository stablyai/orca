// The team rule that bots are only shared with people on the team, asked before anybody new gets one.
// Whoever has a bot already keeps it.
import type { Bot } from '#shared/bot-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { teamsSharingBotsInside } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { resolveOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { receiveFailure } from '../sharing/bot-share-receive'
import type { BotInviteCloudCall } from './bot-invite-email'
import { readTeamMembers } from './team-list-read'

/** Refuses people outside a team of the owner that has the rule; with two, they have to be on both.
 *  Absent accountId: only invited, so the address decides. */
export async function assertInsideTeams(
  people: readonly { accountId?: string; email?: string }[],
  call: BotInviteCloudCall | null
): Promise<void> {
  if (people.length === 0) {
    return
  }
  const signIn = await resolveOrcaServerSignIn()
  const answered = await signIn?.refreshIfSignedIn({ notifyUnchanged: false })
  // Without an answer, the rules as last known.
  const teams = teamsSharingBotsInside()
  const lists = await Promise.all(
    teams.map(async (orgId) => (answered ? readTeamMembers(call, orgId) : null))
  )
  for (const members of lists) {
    if (!members) {
      throw receiveFailure('unreachable')
    }
    const isOn = ({ accountId, email }: (typeof people)[number]) =>
      members.some((member) =>
        // Who never signed in to Orca is on the list by address alone.
        accountId && member.userId
          ? member.userId === accountId
          : email !== undefined && member.email === email
      )
    if (!people.every(isOn)) {
      throw new BotFailureError('shareOutsideTeam')
    }
  }
}

/** A yes to an open invitation is new sharing; another device of somebody who has the bot isn't. */
export async function assertMayAccept(
  bots: readonly Pick<Bot, 'id' | 'shares'>[],
  { botId, shareId, accountId }: { botId: string; shareId: string; accountId: string },
  call: BotInviteCloudCall | null
): Promise<void> {
  const shares = bots.find(({ id }) => id === botId)?.shares
  const share = shares?.find((entry) => entry.shareId === shareId)
  if (share?.kind !== 'account' || share.acceptedAt === undefined) {
    await assertInsideTeams([{ accountId, email: share?.email }], call)
  }
}
