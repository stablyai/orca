// The file of the teams that bots are shared with, and who was on each team when it was last read.
import { z } from 'zod'
import { BotTeamSchema } from '#shared/bots/sharing/bot-share-role'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

/** Without an account until they first sign in to Orca. */
const TeamMemberSchema = lazyZodSchema(() =>
  z.object({ accountId: z.string().nullable(), email: z.string().optional() })
)
export type TeamMember = z.infer<typeof TeamMemberSchema>
export type TeamMembers = Readonly<Record<string, readonly TeamMember[]>>

export const TeamsFile = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    teams: z.record(z.string(), BotTeamSchema),
    members: z.record(z.string(), z.array(TeamMemberSchema)).catch({})
  })
)
