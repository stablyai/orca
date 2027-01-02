// The file of the teams that bots are shared with, and who was on each team when it was last read.
import { z } from 'zod'
import { BotTeamSchema, type BotTeam } from '#shared/bots/sharing/bot-share-role'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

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

export async function writeTeamsFile(
  file: string,
  teams: ReadonlyMap<string, BotTeam>,
  members: TeamMembers,
  onPublished?: () => void
): Promise<void> {
  const contents = { v: 1, teams: Object.fromEntries(teams), members }
  await writeSecureFileAsync(file, JSON.stringify(contents, null, 2), {
    durable: true,
    onPublished
  })
}
