import { EpochMsSchema, OpaqueIdSchema } from '@orca-cloud/push-contract'
import { z } from 'zod'

// Global workspace id for linked Discord accounts, DMs, and global default routing.
export const DISCORD_WORKSPACE = 'discord.com' as const
export const DISCORD_SNOWFLAKE_PATTERN = /^\d{17,20}$/
// User id ("123...") or role id ("&123...") inside sharedAppWorkspaces[].members.
export const DISCORD_MEMBER_PATTERN = /^&?\d{17,20}$/
export const DISCORD_ROLE_MEMBER_PATTERN = /^&\d{17,20}$/

const DiscordSnowflakeSchema = z.string().regex(DISCORD_SNOWFLAKE_PATTERN)
const DiscordRoleMemberSchema = z.string().regex(DISCORD_ROLE_MEMBER_PATTERN)

// Drop an unparseable list entry instead of rejecting the whole response.
function tolerantArray<T extends z.ZodTypeAny>(item: T) {
  return z.array(z.unknown()).transform((items): z.infer<T>[] =>
    items.flatMap((entry) => {
      const parsed = item.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  )
}

// POST `${discord}/install`: starts a server install (scope=bot only, copyable to a server admin).
export const ConnectorDiscordInstallRequestSchema = z.object({ v: z.literal(1) })
export const ConnectorDiscordInstallResponseSchema = z.object({
  authorizeUrl: z.string().url(),
  expiresAt: EpochMsSchema
})

export const ConnectorDiscordUserSchema = z.object({
  userId: DiscordSnowflakeSchema,
  username: z.string().min(1),
  displayName: z.string(),
  // Global default on discord.com for this linked user; absent on clouds that send one top-level default.
  defaultBotId: z.string().nullable().optional()
})

export const ConnectorDiscordGuildSchema = z.object({
  guildId: DiscordSnowflakeSchema,
  name: z.string(),
  installed: z.boolean(),
  joined: z.boolean(),
  defaultBotId: z.string().nullable(),
  // Per-linked-user defaults in this server, keyed by Discord user id.
  defaultBotByUserId: z.record(DiscordSnowflakeSchema, z.string().nullable()).optional(),
  connectedAt: EpochMsSchema.nullable()
})

// GET `${discord}/state`: linked Discord users, global default, and connected servers.
export const ConnectorDiscordStateSchema = z.object({
  allowed: z.boolean(),
  canInstall: z.boolean(),
  accounts: tolerantArray(ConnectorDiscordUserSchema),
  defaultBotId: z.string().nullable(),
  guilds: tolerantArray(ConnectorDiscordGuildSchema)
})

export const ConnectorDiscordGuildListEntrySchema = z.object({
  guildId: DiscordSnowflakeSchema,
  name: z.string(),
  joined: z.boolean()
})

// GET `${discord}/guilds`: installed servers the account's linked Discord user can join.
export const ConnectorDiscordGuildsResponseSchema = z.object({
  guilds: tolerantArray(ConnectorDiscordGuildListEntrySchema)
})

// POST `${discord}/guilds/:guildId/join`: attach this Orca account to an already-installed server.
export const ConnectorDiscordJoinGuildRequestSchema = z.object({ v: z.literal(1) })
export const ConnectorDiscordJoinGuildResponseSchema = z.object({
  guild: ConnectorDiscordGuildSchema
})

// PUT `${discord}/default-bot` and `${discord}/guilds/:guildId/default-bot`: set or clear default.
export const ConnectorDiscordDefaultBotRequestSchema = z.object({
  v: z.literal(1),
  botId: OpaqueIdSchema.nullable(),
  userId: DiscordSnowflakeSchema.optional()
})

// GET `${discord}/guilds/:guildId/people?q=`: server roles (&<roleId>) and seen people.
export const ConnectorDiscordRoleSchema = z.object({
  id: DiscordRoleMemberSchema,
  name: z.string().min(1),
  color: z.number().int().min(0).max(0xffffff),
  position: z.number().int()
})

export const ConnectorDiscordSeenPersonSchema = z.object({
  id: DiscordSnowflakeSchema,
  name: z.string(),
  handle: z.string(),
  avatarUrl: z.string().url().max(2048).optional(),
  lastSeenAt: EpochMsSchema
})

export const ConnectorDiscordPeopleResponseSchema = z.object({
  roles: tolerantArray(ConnectorDiscordRoleSchema),
  people: tolerantArray(ConnectorDiscordSeenPersonSchema),
  complete: z.boolean()
})

// DELETE `${discord}/guilds/:guildId`: disconnect this account; bot leaves only on the last one.
export const ConnectorDiscordDisconnectResponseSchema = z.object({
  leftGuild: z.boolean()
})

export type ConnectorDiscordInstallRequest = z.infer<typeof ConnectorDiscordInstallRequestSchema>
export type ConnectorDiscordInstallResponse = z.infer<typeof ConnectorDiscordInstallResponseSchema>
export type ConnectorDiscordUser = z.infer<typeof ConnectorDiscordUserSchema>
export type ConnectorDiscordGuild = z.infer<typeof ConnectorDiscordGuildSchema>
export type ConnectorDiscordState = z.infer<typeof ConnectorDiscordStateSchema>
export type ConnectorDiscordGuildListEntry = z.infer<typeof ConnectorDiscordGuildListEntrySchema>
export type ConnectorDiscordGuildsResponse = z.infer<typeof ConnectorDiscordGuildsResponseSchema>
export type ConnectorDiscordJoinGuildRequest = z.infer<
  typeof ConnectorDiscordJoinGuildRequestSchema
>
export type ConnectorDiscordJoinGuildResponse = z.infer<
  typeof ConnectorDiscordJoinGuildResponseSchema
>
export type ConnectorDiscordDefaultBotRequest = z.infer<
  typeof ConnectorDiscordDefaultBotRequestSchema
>
export type ConnectorDiscordRole = z.infer<typeof ConnectorDiscordRoleSchema>
export type ConnectorDiscordSeenPerson = z.infer<typeof ConnectorDiscordSeenPersonSchema>
export type ConnectorDiscordPeopleResponse = z.infer<typeof ConnectorDiscordPeopleResponseSchema>
export type ConnectorDiscordDisconnectResponse = z.infer<
  typeof ConnectorDiscordDisconnectResponseSchema
>
