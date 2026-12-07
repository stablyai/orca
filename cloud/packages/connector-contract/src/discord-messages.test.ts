import { describe, expect, it } from 'vitest'
import { canAskBot } from './bot-askers.js'
import { ConnectorLinksResponseSchema } from './connector-endpoints.js'
import {
  ConnectorDiscordDefaultBotRequestSchema,
  ConnectorDiscordDisconnectResponseSchema,
  ConnectorDiscordGuildsResponseSchema,
  ConnectorDiscordInstallRequestSchema,
  ConnectorDiscordInstallResponseSchema,
  ConnectorDiscordJoinGuildRequestSchema,
  ConnectorDiscordJoinGuildResponseSchema,
  ConnectorDiscordPeopleResponseSchema,
  ConnectorDiscordStateSchema,
  DISCORD_WORKSPACE
} from './discord-messages.js'

const GUILD_ID = '100000000000000001'
const OWNER_ID = '200000000000000002'
const USER_ID = '200000000000000003'
const STRANGER_ID = '200000000000000099'
const ROLE_ENG = '&300000000000000001'
const ROLE_OTHER = '&300000000000000002'
const SAMPLE_EPOCH_MS = 1_800_000_000_000

const sampleGuild = {
  guildId: GUILD_ID,
  name: 'Example Server',
  installed: true,
  joined: true,
  defaultBotId: 'bot-1',
  defaultBotByUserId: { [OWNER_ID]: 'bot-1', [USER_ID]: null },
  connectedAt: SAMPLE_EPOCH_MS
}

describe('canAskBot extraMemberIds', () => {
  it('matches role entries in extraMemberIds without altering existing callers or DMs', () => {
    const bot = {
      ownerUserId: OWNER_ID,
      members: [USER_ID, ROLE_ENG],
      sharedAccountIds: ['acct-shared']
    }

    // Existing 2-arg and 3-arg callers behave identically.
    expect(canAskBot(bot, OWNER_ID)).toBe(true)
    expect(canAskBot(bot, USER_ID)).toBe(true)
    expect(canAskBot(bot, STRANGER_ID)).toBe(false)
    expect(canAskBot(bot, STRANGER_ID, ['acct-shared'])).toBe(true)
    expect(canAskBot(bot, STRANGER_ID, ['acct-other'])).toBe(false)

    // Optional 4th arg matches role entries against members only.
    expect(canAskBot(bot, STRANGER_ID, [], [ROLE_OTHER, ROLE_ENG])).toBe(true)
    expect(canAskBot(bot, STRANGER_ID, [], [ROLE_OTHER])).toBe(false)
    expect(canAskBot(bot, STRANGER_ID, [], [])).toBe(false)
    expect(canAskBot(bot, STRANGER_ID, [], [`&${USER_ID}`])).toBe(false)
    expect(canAskBot({ ownerUserId: OWNER_ID, members: [] }, STRANGER_ID, [], [OWNER_ID])).toBe(
      false
    )

    // DM workspace rows carry empty members, so roles never authorize DMs.
    const dmBot = { ownerUserId: OWNER_ID, members: [], sharedAccountIds: ['acct-shared'] }
    expect(canAskBot(dmBot, OWNER_ID, [], [])).toBe(true)
    expect(canAskBot(dmBot, STRANGER_ID, ['acct-shared'], [])).toBe(true)
    expect(canAskBot(dmBot, STRANGER_ID, [], [ROLE_ENG])).toBe(false)
  })
})

describe('discord route schemas', () => {
  it('validates install, join, default-bot, and disconnect payloads and rejects bad ids', () => {
    expect(ConnectorDiscordInstallRequestSchema.safeParse({ v: 1 }).success).toBe(true)
    expect(ConnectorDiscordInstallRequestSchema.safeParse({ v: 2 }).success).toBe(false)

    const installResponse = {
      authorizeUrl: 'https://discord.com/oauth2/authorize?client_id=100000000000000000',
      expiresAt: SAMPLE_EPOCH_MS
    }
    expect(ConnectorDiscordInstallResponseSchema.parse(installResponse)).toEqual(installResponse)
    expect(
      ConnectorDiscordInstallResponseSchema.safeParse({
        ...installResponse,
        authorizeUrl: 'not-a-url'
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordInstallResponseSchema.safeParse({ ...installResponse, expiresAt: -1 }).success
    ).toBe(false)

    expect(ConnectorDiscordJoinGuildRequestSchema.safeParse({ v: 1 }).success).toBe(true)
    expect(ConnectorDiscordJoinGuildRequestSchema.safeParse({}).success).toBe(false)
    expect(ConnectorDiscordJoinGuildResponseSchema.parse({ guild: sampleGuild })).toEqual({
      guild: sampleGuild
    })
    expect(
      ConnectorDiscordJoinGuildResponseSchema.safeParse({
        guild: { ...sampleGuild, guildId: 'not-a-snowflake' }
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordJoinGuildResponseSchema.safeParse({
        guild: { ...sampleGuild, connectedAt: 1.5 }
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordJoinGuildResponseSchema.safeParse({
        guild: { ...sampleGuild, defaultBotByUserId: { bad: 'bot-1' } }
      }).success
    ).toBe(false)

    expect(
      ConnectorDiscordDefaultBotRequestSchema.safeParse({ v: 1, botId: 'bot-1' }).success
    ).toBe(true)
    expect(
      ConnectorDiscordDefaultBotRequestSchema.safeParse({
        v: 1,
        botId: null,
        userId: OWNER_ID
      }).success
    ).toBe(true)
    expect(ConnectorDiscordDefaultBotRequestSchema.safeParse({ v: 1, botId: '' }).success).toBe(
      false
    )
    expect(
      ConnectorDiscordDefaultBotRequestSchema.safeParse({
        v: 1,
        botId: 'bot-1',
        userId: ROLE_ENG
      }).success
    ).toBe(false)

    expect(ConnectorDiscordDisconnectResponseSchema.parse({ leftGuild: true })).toEqual({
      leftGuild: true
    })
    expect(ConnectorDiscordDisconnectResponseSchema.safeParse({}).success).toBe(false)
  })

  it('drops malformed entries in state, guilds, and people lists instead of failing the response', () => {
    const validAccount = {
      userId: OWNER_ID,
      username: 'example_user',
      displayName: 'Example User',
      defaultBotId: 'bot-1'
    }
    const state = ConnectorDiscordStateSchema.parse({
      allowed: true,
      canInstall: true,
      accounts: [
        validAccount,
        { userId: 'bad', username: 'broken', displayName: '' },
        { userId: USER_ID, username: '', displayName: 'Missing Username' }
      ],
      defaultBotId: 'bot-1',
      guilds: [sampleGuild, { ...sampleGuild, guildId: 'short' }]
    })
    expect(state.accounts).toEqual([validAccount])
    expect(state.guilds).toEqual([sampleGuild])
    expect(
      ConnectorDiscordStateSchema.safeParse({
        allowed: true,
        canInstall: false,
        accounts: 'not-an-array',
        defaultBotId: null,
        guilds: []
      }).success
    ).toBe(false)

    const guilds = ConnectorDiscordGuildsResponseSchema.parse({
      guilds: [
        { guildId: GUILD_ID, name: 'Example Server', joined: false },
        { guildId: 'bad', name: 'Broken Server', joined: false }
      ]
    })
    expect(guilds.guilds).toEqual([{ guildId: GUILD_ID, name: 'Example Server', joined: false }])

    const validRole = { id: ROLE_ENG, name: 'Engineering', color: 0x3498db, position: 4 }
    const validPerson = {
      id: USER_ID,
      name: 'Example Teammate',
      handle: 'teammate',
      avatarUrl: 'https://cdn.discordapp.com/avatars/200000000000000003/abc.png',
      lastSeenAt: SAMPLE_EPOCH_MS
    }
    const validNoAvatar = {
      id: OWNER_ID,
      name: 'Example Owner',
      handle: 'owner',
      lastSeenAt: SAMPLE_EPOCH_MS
    }
    const people = ConnectorDiscordPeopleResponseSchema.parse({
      roles: [
        validRole,
        // Bare snowflake without '&' prefix must not parse as a role id.
        { id: '300000000000000001', name: 'Unprefixed', color: 0, position: 1 },
        { id: ROLE_OTHER, name: 'Bad Color', color: 0x1000000, position: 1 },
        { id: ROLE_OTHER, name: '', color: 0, position: 1 }
      ],
      people: [
        validPerson,
        validNoAvatar,
        { id: 'bad', name: 'Bad Id', handle: 'bad', lastSeenAt: SAMPLE_EPOCH_MS },
        {
          id: STRANGER_ID,
          name: 'Bad Avatar',
          handle: 'bad_avatar',
          avatarUrl: 'not-a-url',
          lastSeenAt: SAMPLE_EPOCH_MS
        }
      ],
      complete: true
    })
    expect(people).toEqual({
      roles: [validRole],
      people: [validPerson, validNoAvatar],
      complete: true
    })
  })

  it('accepts discord links and skips unknown future link sources', () => {
    const parsed = ConnectorLinksResponseSchema.parse({
      links: [
        {
          source: 'discord',
          workspaceId: DISCORD_WORKSPACE,
          workspaceName: '',
          userId: OWNER_ID,
          name: 'Example User',
          linkedAt: SAMPLE_EPOCH_MS
        },
        {
          source: 'future_chat',
          workspaceId: 'future.example',
          workspaceName: 'Future',
          userId: 'u1',
          name: 'Ignored',
          linkedAt: SAMPLE_EPOCH_MS
        }
      ]
    })
    expect(parsed.links).toEqual([
      {
        source: 'discord',
        workspaceId: DISCORD_WORKSPACE,
        workspaceName: '',
        userId: OWNER_ID,
        name: 'Example User',
        linkedAt: SAMPLE_EPOCH_MS
      }
    ])
  })
})
