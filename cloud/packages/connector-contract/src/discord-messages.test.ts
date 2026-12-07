import { describe, expect, it } from 'vitest'
import { canAskBot } from './bot-askers.js'
import { CONNECTOR_CONNECT_SOURCES } from './connect-messages.js'
import {
  CONNECTOR_ERROR_CODES,
  CONNECTOR_LINK_SOURCES,
  CONNECTOR_PATHS,
  ConnectorLinksResponseSchema
} from './connector-endpoints.js'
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
  DISCORD_MEMBER_PATTERN,
  DISCORD_ROLE_MEMBER_PATTERN,
  DISCORD_SNOWFLAKE_PATTERN,
  DISCORD_WORKSPACE
} from './discord-messages.js'
import { ConnectorHelloRequestSchema } from './hello-messages.js'

const GUILD_ID = '100000000000000001'
const OWNER_ID = '200000000000000002'
const USER_ID = '200000000000000003'
const ROLE_ENG = '&300000000000000001'
const ROLE_OTHER = '&300000000000000002'
const SAMPLE_EPOCH_MS = 1_800_000_000_000

const sampleGuild = {
  guildId: GUILD_ID,
  name: 'Example Server',
  installed: true,
  joined: true,
  defaultBotId: 'bot-1',
  connectedAt: SAMPLE_EPOCH_MS
}

describe('canAskBot', () => {
  const bot = {
    ownerUserId: OWNER_ID,
    members: [USER_ID, ROLE_ENG],
    sharedAccountIds: ['acct-shared']
  }

  it('keeps existing 2-arg and 3-arg callers unchanged', () => {
    expect(canAskBot(bot, OWNER_ID)).toBe(true)
    expect(canAskBot(bot, USER_ID)).toBe(true)
    expect(canAskBot(bot, '200000000000000099')).toBe(false)
    expect(canAskBot(bot, '200000000000000099', ['acct-shared'])).toBe(true)
    expect(canAskBot(bot, '200000000000000099', ['acct-other'])).toBe(false)
  })

  it('matches role entries in extraMemberIds and rejects non-matches', () => {
    const stranger = '200000000000000099'
    expect(canAskBot(bot, stranger, [], [ROLE_OTHER, ROLE_ENG])).toBe(true)
    expect(canAskBot(bot, stranger, [], [ROLE_OTHER])).toBe(false)
    expect(canAskBot(bot, stranger, [], [])).toBe(false)
    // Role entries check members only and never impersonate ownerUserId.
    expect(canAskBot({ ownerUserId: OWNER_ID, members: [] }, stranger, [], [OWNER_ID])).toBe(false)
  })

  it('authorizes DMs by owner or shared account only when members is empty', () => {
    const dmBot = { ownerUserId: OWNER_ID, members: [], sharedAccountIds: ['acct-shared'] }
    expect(canAskBot(dmBot, OWNER_ID, [], [])).toBe(true)
    expect(canAskBot(dmBot, USER_ID, ['acct-shared'], [])).toBe(true)
    expect(canAskBot(dmBot, USER_ID, [], [ROLE_ENG])).toBe(false)
  })
})

describe('discord contract constants and patterns', () => {
  it('registers discord paths, sources, and error codes', () => {
    expect(DISCORD_WORKSPACE).toBe('discord.com')
    expect(CONNECTOR_PATHS.discord).toBe('/v1/connector/discord')
    expect(CONNECTOR_CONNECT_SOURCES).toContain('discord')
    expect(CONNECTOR_LINK_SOURCES).toContain('discord')
    for (const code of [
      'discord_not_allowed',
      'discord_capacity_reached',
      'discord_unavailable',
      'not_connected',
      'not_a_member'
    ] as const) {
      expect(CONNECTOR_ERROR_CODES).toContain(code)
    }
  })

  it('validates Discord snowflake, member, and role member patterns', () => {
    expect(DISCORD_SNOWFLAKE_PATTERN.test('1'.repeat(17))).toBe(true)
    expect(DISCORD_SNOWFLAKE_PATTERN.test('1'.repeat(20))).toBe(true)
    expect(DISCORD_SNOWFLAKE_PATTERN.test('1'.repeat(16))).toBe(false)
    expect(DISCORD_SNOWFLAKE_PATTERN.test('1'.repeat(21))).toBe(false)
    expect(DISCORD_SNOWFLAKE_PATTERN.test(ROLE_ENG)).toBe(false)

    expect(DISCORD_MEMBER_PATTERN.test(USER_ID)).toBe(true)
    expect(DISCORD_MEMBER_PATTERN.test(ROLE_ENG)).toBe(true)
    expect(DISCORD_MEMBER_PATTERN.test(`&${ROLE_ENG}`)).toBe(false)
    expect(DISCORD_MEMBER_PATTERN.test('not-a-snowflake')).toBe(false)

    expect(DISCORD_ROLE_MEMBER_PATTERN.test(ROLE_ENG)).toBe(true)
    expect(DISCORD_ROLE_MEMBER_PATTERN.test(USER_ID)).toBe(false)
  })
})

describe('discord route schemas', () => {
  it('validates install request and response', () => {
    expect(ConnectorDiscordInstallRequestSchema.safeParse({ v: 1 }).success).toBe(true)
    expect(ConnectorDiscordInstallRequestSchema.safeParse({ v: 2 }).success).toBe(false)

    const response = {
      authorizeUrl: 'https://discord.com/oauth2/authorize?client_id=100000000000000000',
      expiresAt: SAMPLE_EPOCH_MS
    }
    expect(ConnectorDiscordInstallResponseSchema.parse(response)).toEqual(response)
    expect(
      ConnectorDiscordInstallResponseSchema.safeParse({ ...response, authorizeUrl: 'not-a-url' })
        .success
    ).toBe(false)
    expect(
      ConnectorDiscordInstallResponseSchema.safeParse({ ...response, expiresAt: -1 }).success
    ).toBe(false)
  })

  it('validates state, guilds, and join payloads', () => {
    const state = {
      allowed: true,
      canInstall: true,
      accounts: [{ userId: OWNER_ID, username: 'example_user', displayName: 'Example User' }],
      defaultBotId: null,
      guilds: [sampleGuild, { ...sampleGuild, guildId: '100000000000000002', connectedAt: null }]
    }
    expect(ConnectorDiscordStateSchema.parse(state)).toEqual(state)
    expect(
      ConnectorDiscordStateSchema.safeParse({
        ...state,
        accounts: [{ userId: 'bad', username: 'example_user', displayName: '' }]
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordStateSchema.safeParse({
        ...state,
        accounts: [{ userId: OWNER_ID, username: '', displayName: 'Example User' }]
      }).success
    ).toBe(false)

    expect(
      ConnectorDiscordGuildsResponseSchema.parse({
        guilds: [{ guildId: GUILD_ID, name: 'Example Server', joined: false }]
      }).guilds
    ).toHaveLength(1)
    expect(
      ConnectorDiscordGuildsResponseSchema.safeParse({
        guilds: [{ guildId: 'short', name: 'Example Server', joined: false }]
      }).success
    ).toBe(false)

    expect(ConnectorDiscordJoinGuildRequestSchema.safeParse({ v: 1 }).success).toBe(true)
    expect(ConnectorDiscordJoinGuildRequestSchema.safeParse({}).success).toBe(false)
    expect(ConnectorDiscordJoinGuildResponseSchema.parse({ guild: sampleGuild })).toEqual({
      guild: sampleGuild
    })
    expect(
      ConnectorDiscordJoinGuildResponseSchema.safeParse({
        guild: { ...sampleGuild, connectedAt: 1.5 }
      }).success
    ).toBe(false)
  })

  it('validates default-bot requests', () => {
    expect(ConnectorDiscordDefaultBotRequestSchema.safeParse({ v: 1, botId: 'bot-1' }).success).toBe(
      true
    )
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
        userId: 'not-a-snowflake'
      }).success
    ).toBe(false)
  })

  it('validates people (roles and seen people) and disconnect responses', () => {
    const people = {
      roles: [{ id: ROLE_ENG, name: 'Engineering', color: 0x3498db, position: 4 }],
      people: [
        {
          id: USER_ID,
          name: 'Example Teammate',
          handle: 'teammate',
          avatarUrl: 'https://cdn.discordapp.com/avatars/200000000000000003/abc.png',
          lastSeenAt: SAMPLE_EPOCH_MS
        },
        {
          id: OWNER_ID,
          name: 'Example Owner',
          handle: 'owner',
          lastSeenAt: SAMPLE_EPOCH_MS
        }
      ],
      complete: true
    }
    expect(ConnectorDiscordPeopleResponseSchema.parse(people)).toEqual(people)
    expect(
      ConnectorDiscordPeopleResponseSchema.safeParse({
        ...people,
        roles: [{ id: '300000000000000001', name: 'Engineering', color: 0, position: 1 }]
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordPeopleResponseSchema.safeParse({
        ...people,
        roles: [{ id: ROLE_ENG, name: 'Engineering', color: 0x1000000, position: 1 }]
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordPeopleResponseSchema.safeParse({
        ...people,
        roles: [{ id: ROLE_ENG, name: '', color: 0, position: 1 }]
      }).success
    ).toBe(false)
    expect(
      ConnectorDiscordPeopleResponseSchema.safeParse({
        ...people,
        people: [{ id: 'bad', name: 'X', handle: 'x', lastSeenAt: SAMPLE_EPOCH_MS }]
      }).success
    ).toBe(false)

    expect(ConnectorDiscordDisconnectResponseSchema.parse({ leftGuild: true })).toEqual({
      leftGuild: true
    })
    expect(ConnectorDiscordDisconnectResponseSchema.safeParse({}).success).toBe(false)
  })
})

describe('discord compatibility in shared contract schemas', () => {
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
          source: 'future_source',
          workspaceId: 'example.test',
          workspaceName: 'Example',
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

  it('accepts discord DM and role-bearing guild workspace rows in hello and drops unknown sources', () => {
    const parsed = ConnectorHelloRequestSchema.parse({
      v: 1,
      contract: 1,
      orcaVersion: '1.4.230',
      platform: 'darwin',
      runtime: 'desktop',
      hostName: 'example-host',
      promptKinds: [],
      features: [],
      sources: ['slack', 'discord'],
      bots: [
        {
          id: 'bot-1',
          name: 'Helper',
          agent: 'claude',
          members: [],
          paused: false,
          sharedAppWorkspaces: [
            { source: 'discord', workspaceId: DISCORD_WORKSPACE, members: [] },
            { source: 'discord', workspaceId: GUILD_ID, members: [USER_ID, ROLE_ENG] },
            { source: 'future_source', workspaceId: 'w1', members: [] }
          ]
        }
      ]
    })
    expect(parsed.bots?.[0]?.sharedAppWorkspaces).toEqual([
      { source: 'discord', workspaceId: DISCORD_WORKSPACE, members: [] },
      { source: 'discord', workspaceId: GUILD_ID, members: [USER_ID, ROLE_ENG] }
    ])
  })
})
