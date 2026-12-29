// Who is on the owner's team, read from Orca Cloud's sign-in service as the bot's owner.
import { z } from 'zod'
import { TEAM_ROLES, type BotTeam } from '#shared/bots/sharing/bot-share-role'
import { BotShareEmailSchema, normalizeShareEmail } from '#shared/bots/sharing/bot-team-shares'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-request-error'
import type { BotInviteCloudCall } from './bot-invite-email'

const READ_TIMEOUT_MS = 15_000
/** Windows opened together, and a check beside them, share one read. */
const SHARED_FOR_MS = 30_000

const TeamMembers = lazyZodSchema(() =>
  z.object({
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
 *  nothing sure, or a list without the owner. `at` is when it was asked. */
export type TeamListRead = { at: number } & (
  | { kind: 'team'; people: BotTeam['people'] }
  | { kind: 'not-on-it' }
  | { kind: 'unread' }
)

type Answer = { status: number; body: unknown }

/** The answer as said of `ownerId`; everybody but them. */
export function teamListOf({ status, body }: Answer, ownerId: string, at: number): TeamListRead {
  if (status === 403 && z.object({ error: z.literal('not_a_member') }).safeParse(body).success) {
    return { kind: 'not-on-it', at }
  }
  const members = status === 200 ? TeamMembers.safeParse(body).data?.members : undefined
  if (!members?.some((member) => member.userId === ownerId)) {
    return { kind: 'unread', at }
  }
  const people = members.flatMap(({ userId, email, displayName, role }) => {
    const name = displayName?.trim()
    return userId && userId !== ownerId
      ? [{ accountId: userId, role, ...(email ? { email } : {}), ...(name ? { name } : {}) }]
      : []
  })
  return { kind: 'team', people, at }
}

export async function askForTeam(
  call: BotInviteCloudCall | null,
  orgId: string,
  fetchImpl: typeof fetch = mainSessionFetch
): Promise<Answer | null> {
  const result = await call?.(async (token, apiBaseUrl) => {
    const response = await fetchImpl(
      `${apiBaseUrl}/v1/desktop/orgs/${encodeURIComponent(orgId)}/members`,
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

/** Reads each team once at a time for everybody who asks, however many bots are shared with it. */
export class TeamLists {
  private readonly reads = new Map<string, { at: number; read: Promise<TeamListRead> }>()
  private readonly last = new Map<string, TeamListRead>()

  constructor(
    private readonly deps: {
      ask: (orgId: string) => Promise<Answer | null>
      account: () => string | null
      now: () => number
    }
  ) {}

  read(orgId: string, ownerId: string): Promise<TeamListRead> {
    const key = `${ownerId}\0${orgId}`
    const at = this.deps.now()
    const shared = this.reads.get(key)
    if (shared && at >= shared.at && at - shared.at < SHARED_FOR_MS) {
      return shared.read
    }
    const read = this.ask(orgId, ownerId, at)
    this.reads.set(key, { at, read })
    return read.then((answer) => {
      this.last.set(key, answer)
      return answer
    })
  }

  /** The newest answer, without asking. */
  known(orgId: string, ownerId: string): TeamListRead | undefined {
    return this.last.get(`${ownerId}\0${orgId}`)
  }

  private async ask(orgId: string, ownerId: string, at: number): Promise<TeamListRead> {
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
    return answer && asOwner() ? teamListOf(answer, ownerId, at) : { kind: 'unread', at }
  }
}
