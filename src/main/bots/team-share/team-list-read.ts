// Who is on the owner's team, read from Orca Cloud's sign-in service as the bot's owner.
import { z } from 'zod'
import { TEAM_ROLES, type BotTeam } from '#shared/bots/sharing/bot-share-role'
import { BotShareEmailSchema, normalizeShareEmail } from '#shared/bots/sharing/bot-team-shares'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-request-error'
import type { BotInviteCloudCall } from './bot-invite-email'
import type { BotShareRoles } from './bot-share-roles'
import type { TeamMember } from './bot-teams-file'

const READ_TIMEOUT_MS = 15_000

const TeamMembers = lazyZodSchema(() =>
  z.object({
    /** Whether the team pays for a plan; absent when billing gave no answer. */
    teamPlan: z.boolean().optional(),
    members: z.array(
      z.object({
        // Null until they first sign in to Orca.
        userId: z.string().min(1).max(128).nullable(),
        // Someone with an email no share could hold keeps their role.
        email: z
          .string()
          .transform(normalizeShareEmail)
          .pipe(BotShareEmailSchema)
          .optional()
          .catch(undefined),
        displayName: z.string().optional(),
        role: z.enum(TEAM_ROLES).catch('member')
      })
    )
  })
)

/** `not-on-it`: the service does not see the owner on that team, or no such team. `unread`: it said
 *  nothing sure, a list without the owner, or no yes to the team's plan. `at` is when it was asked. */
export type TeamListRead = { at: number; members?: TeamMember[] } & (
  | { kind: 'team'; people: BotTeam['people'] }
  | { kind: 'not-on-it' }
  | { kind: 'unread' }
)

type Answer = { status: number; body: unknown }

/** The answer as said of `ownerId`; everybody but them. */
function teamListOf({ status, body }: Answer, ownerId: string, at: number): TeamListRead {
  if (status === 403 && z.object({ error: z.literal('not_a_member') }).safeParse(body).success) {
    return { kind: 'not-on-it', at }
  }
  const list = status === 200 ? TeamMembers.safeParse(body).data : undefined
  const members = list?.members
  if (!members?.some((member) => member.userId === ownerId)) {
    return { kind: 'unread', at }
  }
  const everybody = members.map(({ userId, email }) => ({ accountId: userId, email }))
  // Without a plan as without an answer: people through the team wait, and nothing of theirs ends.
  if (list?.teamPlan !== true) {
    return { kind: 'unread', members: everybody, at }
  }
  const people = new Map<string, BotTeam['people'][number]>()
  for (const { userId, email, displayName, role } of members) {
    const name = displayName?.trim()
    // Listed twice, a person has the lesser role.
    if (userId && userId !== ownerId && people.get(userId)?.role !== 'member') {
      people.set(userId, {
        accountId: userId,
        role: people.get(userId)?.role === 'admin' && role === 'owner' ? 'admin' : role,
        ...(email ? { email } : {}),
        ...(name ? { name } : {})
      })
    }
  }
  return { kind: 'team', people: [...people.values()], members: everybody, at }
}

export async function askForTeam(
  call: BotInviteCloudCall | null,
  orgId: string,
  fetchImpl: typeof fetch = mainSessionFetch
): Promise<Answer | null> {
  const result = await call?.(async (token, apiBaseUrl) => {
    const response = await fetchImpl(
      `${apiBaseUrl}/v1/desktop/orgs/${encodeURIComponent(orgId)}/members?plan=1`,
      {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(READ_TIMEOUT_MS)
      }
    )
    if (response.status === 401) {
      throw new OrcaCloudRequestError(401)
    }
    return { status: response.status, body: await response.json().catch(() => null) }
  })
  return result?.status === 'ok' ? result.value : null
}

export type SeenTeam = Pick<BotTeam, 'orgId' | 'ownerId'>

const keyOf = ({ orgId, ownerId }: SeenTeam) => `${ownerId}\0${orgId}`

/** The one way a team is read: whoever asks while a read runs gets its answer too. */
export class TeamLists {
  private readonly asking = new Map<string, Promise<TeamListRead>>()
  private readonly askedAt = new Map<string, number>()
  private readonly last = new Map<string, TeamListRead>()

  constructor(
    private readonly deps: {
      /** Keeps who was on each team when it was last read. */
      saved: Pick<BotShareRoles, 'lastMembers' | 'saveMembers'>
      ask: (orgId: string) => Promise<Answer | null>
      account: () => string | null
      /** Gives the answer to every bot of the team, before anybody who asked has it. */
      apply: (team: SeenTeam, read: TeamListRead) => Promise<void>
    }
  ) {}

  /** Asks, unless that was done less than `gapMs` ago: then what is known. */
  async read(team: SeenTeam, gapMs: number): Promise<TeamListRead | undefined> {
    const key = keyOf(team)
    const at = Date.now()
    const asked = this.askedAt.get(key)
    if (!this.asking.has(key)) {
      if (asked !== undefined && Math.abs(at - asked) < gapMs) {
        return this.last.get(key)
      }
      this.askedAt.set(key, at)
      this.asking.set(
        key,
        this.ask(team, at).finally(() => this.asking.delete(key))
      )
    }
    return await this.asking.get(key)
  }

  /** The newest answer, without asking; none after a read that failed. */
  known(team: SeenTeam): TeamListRead | undefined {
    return this.last.get(keyOf(team))
  }

  /** Who was on it when it was last read, also before a restart, whatever a later read or its plan says. */
  lastGood(team: SeenTeam): readonly TeamMember[] | undefined {
    return this.deps.saved.lastMembers(keyOf(team))
  }

  private async ask(team: SeenTeam, at: number): Promise<TeamListRead> {
    const { orgId, ownerId } = team
    // Signed out, or another account: whatever is said is not about this owner.
    const asOwner = () => this.deps.account() === ownerId
    const answer = asOwner()
      ? await this.deps.ask(orgId).catch((error: unknown) => {
          console.warn(
            '[bots] could not read the team:',
            error instanceof Error ? error.message : error
          )
          return null
        })
      : null
    const read = answer && asOwner() ? teamListOf(answer, ownerId, at) : null
    if (read?.members) {
      await this.deps.saved.saveMembers(keyOf(team), read.members)
    }
    if (!read || read.kind === 'unread') {
      this.last.delete(keyOf(team))
      return { kind: 'unread', at }
    }
    this.last.set(keyOf(team), read)
    await this.deps.apply(team, read)
    return read
  }
}
