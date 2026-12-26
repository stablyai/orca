import { describe, expect, it } from 'vitest'
import { BotMemberSchema, botDiscordServers, partitionPersistedBots } from '../../shared/bot-types'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'

const GUILD_A = '100000000000000001'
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
})
