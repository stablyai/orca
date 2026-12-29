// Who is on the owner's team, read from Orca Cloud's sign-in service as the bot's owner.
import { z } from 'zod'
import { TEAM_ROLES } from '#shared/bots/sharing/bot-share-role'
import { BotShareEmailSchema, normalizeShareEmail } from '#shared/bots/sharing/bot-team-shares'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-request-error'
import type { BotInviteCloudCall } from './bot-invite-email'
import type { TeamPerson } from './team-share-plan'

const READ_TIMEOUT_MS = 15_000

const TeamMembers = lazyZodSchema(() =>
  z.object({
    members: z.array(
      z.object({
        // Null until they first sign in to Orca.
        userId: z.string().min(1).nullable(),
        // None a share could hold leaves the person out.
        email: z
          .string()
          .transform(normalizeShareEmail)
          .pipe(BotShareEmailSchema)
          .nullable()
          .catch(null),
        displayName: z.string().optional(),
        role: z.enum(TEAM_ROLES).catch('member')
      })
    )
  })
)

/** `not-on-it`: the service says the owner is no longer on that team; `unread`: it said nothing sure. */
export type TeamListRead =
  | { kind: 'team'; people: TeamPerson[] }
  | { kind: 'not-on-it' }
  | { kind: 'unread' }

export async function readTeamList(
  call: BotInviteCloudCall | null,
  orgId: string,
  fetchImpl: typeof fetch = mainSessionFetch
): Promise<TeamListRead> {
  if (!call) {
    return { kind: 'unread' }
  }
  try {
    const result = await call(async (token, apiBaseUrl): Promise<TeamListRead> => {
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
      const body: unknown = await response.json()
      if (response.status === 403) {
        const refused = z.object({ error: z.literal('not_a_member') }).safeParse(body).success
        return { kind: refused ? 'not-on-it' : 'unread' }
      }
      if (!response.ok) {
        return { kind: 'unread' }
      }
      const people = TeamMembers.parse(body).members.flatMap(
        ({ userId, email, displayName, role }) =>
          userId && email
            ? [{ accountId: userId, email, role, name: displayName?.trim() || undefined }]
            : []
      )
      return { kind: 'team', people }
    })
    return result.status === 'ok' ? result.value : { kind: 'unread' }
  } catch (error) {
    console.warn('[bots] could not read the team:', error instanceof Error ? error.message : error)
    return { kind: 'unread' }
  }
}
