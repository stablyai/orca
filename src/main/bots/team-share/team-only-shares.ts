// The team rule that only people on the team may have its members' bots. It is a mark on each share of
// somebody else, which `botShareUsable` reads: kept until a read of the team says otherwise, so one that
// fails takes nobody's access.
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import type { BotController } from '../core/bot-controller'
import type { TeamLists } from './team-list-read'

/** Absent accountId: only invited, so the address decides. */
type Person = { accountId?: string; email?: string }

export class TeamOnlyShares {
  constructor(
    private readonly deps: {
      records: Pick<BotController, 'list' | 'update'>
      lists: Pick<TeamLists, 'read' | 'lastGood'>
      /** The teams of the owner that have the rule; null while that isn't known. */
      teams: () => readonly string[] | null
      account: () => string | null
    }
  ) {}

  /** With two such teams somebody has to be on both. Undefined while a team was never read. */
  isOutside({ accountId, email }: Person, orgIds = this.deps.teams()): boolean | undefined {
    const on = (orgIds ?? []).map((orgId) =>
      this.deps.lists
        .lastGood(this.seen(orgId))
        // Who never signed in to Orca is on the list by address alone.
        ?.some((member) =>
          accountId !== undefined && member.accountId
            ? member.accountId === accountId
            : email !== undefined && member.email === email
        )
    )
    return on.includes(false) || (on.includes(undefined) ? undefined : false)
  }

  async read(gapMs: number): Promise<void> {
    const teams = this.deps.teams() ?? []
    await Promise.all(teams.map((orgId) => this.deps.lists.read(this.seen(orgId), gapMs)))
  }

  /** Refuses a new share with somebody who isn't on the team. */
  async assertInside(people: readonly Person[], gapMs: number): Promise<void> {
    await this.read(gapMs)
    const outside = people.map((person) => this.isOutside(person))
    if (outside.includes(true)) {
      throw new BotFailureError('shareOutsideTeam')
    }
    if (outside.includes(undefined)) {
      throw new Error('Couldn’t read who is on the team. Try again.')
    }
  }

  /** Who is marked loses what they have open; who no longer is may accept the bot again. */
  async mark(): Promise<void> {
    if (!this.deps.teams()) {
      return
    }
    const marked = (share: BotShare): BotShare => {
      const outside = this.isOutside(share.kind === 'account' ? share : { email: share.email })
      return outside === undefined || outside === (share.outside ?? false)
        ? share
        : { ...share, outside: outside || undefined }
    }
    for (const { id, shares } of this.deps.records.list()) {
      if (shares?.some((share) => marked(share) !== share)) {
        await this.deps.records.update(id, (saved) => ({
          shares: (saved.shares ?? []).map(marked)
        }))
      }
    }
  }

  private seen(orgId: string) {
    return { orgId, ownerId: this.deps.account() ?? '' }
  }
}
