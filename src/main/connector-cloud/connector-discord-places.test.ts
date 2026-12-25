import { describe, expect, it } from 'vitest'
import { botLinkOwners, stampBotLinkOwners } from '../../shared/bot-link-owners'
import {
  BotMemberSchema,
  BotSchema,
  botDiscordServers,
  botHasConnector,
  partitionPersistedBots,
  type Bot
} from '../../shared/bot-types'
import { DISCORD_WORKSPACE } from '../../shared/connector-bot-discord-contract'
import { CONNECTOR_DISCORD_READ_FEATURE } from '../../shared/connector-cloud-features'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { hostNeedsConnector } from './connector-connection-need'
import { connectorHello, connectorHelloSaid } from './connector-hello'
import { connectorBots } from './connector-places'
import { isRecord } from './connector-poll-client.test-fixture'
import { fakeMachine } from './fake-connector-seam.test-fixture'

const GUILD_A = '100000000000000001'
const GUILD_B = '100000000000000002'
const USER_1 = '200000000000000001'
const ROLE_ENG = '&300000000000000001'

function sampleRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'entry-1',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function sampleEntry(overrides: Partial<Bot> = {}): Bot {
  return { ...BotSchema.parse(sampleRecord()), ...overrides }
}

describe('Discord connector persistence and hello projection', () => {
  it('reads old records without discordServers, tolerates unknown member kinds, and rejects an 8th server', () => {
    const legacy = sampleRecord({
      members: [
        { id: USER_1, name: 'Jordan', source: 'discord', workspaceId: GUILD_A },
        {
          id: ROLE_ENG,
          name: 'Engineering',
          source: 'discord',
          workspaceId: GUILD_A,
          kind: 'role'
        },
        { id: 'U99', name: 'Future', source: 'discord', workspaceId: GUILD_A, kind: 'channel' }
      ]
    })
    const malformed = sampleRecord({
      id: 'entry-2',
      discordServers: [{ guildId: 'not-a-snowflake', guildName: 'Broken' }]
    })

    const [parsedLegacy, parsedMalformed] = partitionPersistedBots([legacy, malformed], []).bots
    expect(parsedLegacy).toBeDefined()
    expect(parsedLegacy.discordServers).toBeUndefined()
    expect(botDiscordServers(parsedLegacy)).toEqual([])
    expect(parsedLegacy.members[0].kind).toBeUndefined()
    expect(parsedLegacy.members[1].kind).toBe('role')
    expect(parsedLegacy.members[2].kind).toBeUndefined()

    expect(parsedMalformed).toBeDefined()
    expect(parsedMalformed.discordServers).toBeUndefined()
    expect(BotMemberSchema.parse({ id: ROLE_ENG, name: 'Engineering', kind: 'role' }).kind).toBe(
      'role'
    )
    expect(BotMemberSchema.parse({ id: 'x', name: 'Unknown', kind: 'future' }).kind).toBeUndefined()

    const eightServers = Array.from({ length: 8 }, (_, index) => ({
      guildId: `10000000000000000${index + 1}`,
      guildName: `Server ${index + 1}`
    }))
    expect(
      BotUpdate.safeParse({
        botId: 'entry-1',
        updates: { discordServers: eightServers }
      }).success
    ).toBe(false)
    expect(
      BotUpdate.safeParse({
        botId: 'entry-1',
        updates: { discordServers: eightServers.slice(0, 7) }
      }).success
    ).toBe(true)
  })

  it('counts Discord-only records as connected and stamps link owners', () => {
    const plain = sampleEntry()
    expect(botHasConnector(plain)).toBe(false)
    expect(hostNeedsConnector([plain], [])).toBe(false)

    const withDiscord = sampleEntry({
      discordServers: [{ guildId: GUILD_A, guildName: 'Northstar Labs' }]
    })
    expect(botHasConnector(withDiscord)).toBe(true)
    expect(hostNeedsConnector([withDiscord], [])).toBe(true)

    const stamped = stampBotLinkOwners(plain, withDiscord, () => 'acct-1')
    expect(stamped.discordServers).toEqual([
      { guildId: GUILD_A, guildName: 'Northstar Labs', ownerUserId: 'acct-1' }
    ])
    expect(botLinkOwners(stamped)).toEqual(['acct-1'])

    const updated = applyBotUpdates(
      sampleEntry({
        discordServers: [
          { guildId: GUILD_A, guildName: 'Northstar Labs' },
          { guildId: GUILD_B, guildName: 'Fieldwork' }
        ],
        members: [
          { id: USER_1, name: 'Jordan', source: 'discord', workspaceId: GUILD_A },
          { id: ROLE_ENG, name: 'Ops', source: 'discord', workspaceId: GUILD_B, kind: 'role' }
        ]
      }),
      { discordServers: [{ guildId: GUILD_A, guildName: 'Northstar Labs' }] }
    )
    expect(updated.members).toEqual([
      { id: USER_1, name: 'Jordan', source: 'discord', workspaceId: GUILD_A }
    ])
  })

  it('emits discord in hello sources, preserves GitHub ahead of Discord in the 8-row cap, allows &roleId, and excludes @everyone', () => {
    const machine = fakeMachine(() => null)
    const { body } = connectorHello(machine, connectorHelloSaid(machine, null))
    expect(isRecord(body) ? body.sources : []).toContain('discord')
    expect(isRecord(body) ? body.features : []).toContain(CONNECTOR_DISCORD_READ_FEATURE)

    const sevenServers = Array.from({ length: 7 }, (_, index) => ({
      guildId: `10000000000000000${index + 1}`,
      guildName: `Server ${index + 1}`
    }))
    const record = sampleEntry({
      github: {},
      discordServers: sevenServers,
      members: [
        { id: USER_1, name: 'Jordan', source: 'discord', workspaceId: GUILD_A },
        {
          id: ROLE_ENG,
          name: 'Engineering',
          source: 'discord',
          workspaceId: GUILD_A,
          kind: 'role'
        },
        {
          id: `&${GUILD_A}`,
          name: 'everyone',
          source: 'discord',
          workspaceId: GUILD_A,
          kind: 'role'
        },
        { id: 'bad-id', name: 'Bad', source: 'discord', workspaceId: GUILD_A }
      ]
    })

    const [emitted] = connectorBots({ getBots: () => [record] }, true, ['12345', '67890'])
    expect(emitted.sharedAppWorkspaces).toHaveLength(8)
    // GitHub installations stay intact ahead of Discord rows.
    expect(emitted.sharedAppWorkspaces?.slice(0, 2).map((w) => [w.source, w.workspaceId])).toEqual([
      ['github', '12345'],
      ['github', '67890']
    ])
    // Within Discord's remaining slots, the DM row goes first, followed by servers up to the cap.
    expect(emitted.sharedAppWorkspaces?.[2]).toEqual({
      source: 'discord',
      workspaceId: DISCORD_WORKSPACE,
      members: []
    })
    expect(emitted.sharedAppWorkspaces?.[3]).toEqual({
      source: 'discord',
      workspaceId: GUILD_A,
      members: [USER_1, ROLE_ENG]
    })
    expect(emitted.sharedAppWorkspaces?.[7]?.workspaceId).toBe('100000000000000005')
  })
})
