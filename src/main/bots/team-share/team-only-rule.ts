// The team rule that only people on the team may have its members' bots. It is worked out on every use
// from the rule and the members last read, and nothing of it is kept on a share.
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotSharePerson } from '#shared/bots/sharing/bot-team-shares'
import type { TeamMember } from './bot-teams-file'
import type { SeenTeam, TeamLists } from './team-list-read'

/** With two such teams somebody has to be on both. Undefined while the members of one aren't known. */
function isOutsideTeams(
  { accountId, email }: BotSharePerson,
  teams: readonly (readonly TeamMember[] | undefined)[]
): boolean | undefined {
  const on = teams.map((members) =>
    members?.some((member) =>
      // Who never signed in to Orca is on the list by address alone.
      accountId !== undefined && member.accountId
        ? member.accountId === accountId
        : email !== undefined && member.email === email
    )
  )
  return on.includes(false) || (on.includes(undefined) ? undefined : false)
}

export class TeamOnlyRule {
  private lastTeams: readonly SeenTeam[] = []

  constructor(
    private readonly deps: {
      lists: Pick<TeamLists, 'read' | 'lastGood'>
      /** The owner's teams with the rule; null while that isn't known, and the last answer counts. */
      teams: () => readonly SeenTeam[] | null
    }
  ) {}

  private teams(): readonly SeenTeam[] {
    this.lastTeams = this.deps.teams() ?? this.lastTeams
    return this.lastTeams
  }

  isOutside(person: BotSharePerson): boolean | undefined {
    return isOutsideTeams(
      person,
      this.teams().map((team) => this.deps.lists.lastGood(team))
    )
  }

  /** A team whose members were never read is asked again at once. */
  async read(gapMs: number): Promise<void> {
    const { lists } = this.deps
    await Promise.all(
      this.teams().map((team) => lists.read(team, lists.lastGood(team) ? gapMs : 0))
    )
  }

  /** Refuses a new share with somebody who isn't on the team, or may not be. */
  async assertInside(people: readonly BotSharePerson[], gapMs: number): Promise<void> {
    await this.read(gapMs)
    const outside = people.map((person) => this.isOutside(person))
    if (outside.includes(true)) {
      throw new BotFailureError('shareOutsideTeam')
    }
    if (outside.includes(undefined)) {
      throw new Error('Couldn’t read who is on the team. Try again.')
    }
  }
}
