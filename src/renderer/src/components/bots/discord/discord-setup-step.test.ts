import { describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { botConnectorEntries } from '../../../../../shared/bots/connectors/bot-connector-entries'
import { BOT_DISCORD_OFF } from '../../../../../shared/connector-bot-discord-contract'
import { botsAnsweringThere } from '../connectors/connector-sign-out-confirm'
import {
  botDiscordSetupStep,
  discordNeedsHandle,
  discordWorkspaceCapInfo,
  findNewlyConnectedDiscordGuild,
  withDiscordServer
} from './discord-setup-step'

const GUILD_1 = '100000000000000001'
const GUILD_2 = '100000000000000002'
const USER_1 = '200000000000000001'

function sampleEntry(overrides: Partial<Bot> = {}): Bot {
  return {
    ...BotSchema.parse({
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
      updatedAt: 1_700_000_000_000
    }),
    ...overrides
  }
}

describe('Discord connector entries and two-step setup', () => {
  it('registers one connector entry per Discord server', () => {
    const entries = botConnectorEntries(
      sampleEntry({
        discordServers: [
          { guildId: GUILD_1, guildName: 'Northstar Labs' },
          { guildId: GUILD_2, guildName: 'Fieldwork' }
        ]
      }),
      {
        slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
        linearNeedsOwner: () => false,
        discordNeedsOwner: (entry) => entry.guildId === GUILD_2,
        github: { installations: [], needsOwner: false },
        google: { emails: [] },
        composio: { key: undefined, added: false, unread: false, connections: [] },
        tools: { own: [], problems: {} },
        words: {
          webhooks: 'Webhooks',
          viaComposio: 'via Composio',
          composioApps: 'Composio apps',
          titleSeparator: ' · '
        }
      }
    )
    expect(
      entries
        .filter((entry) => entry.kind === 'discord')
        .map((entry) => [entry.kind, entry.key, entry.needsOwner])
    ).toEqual([
      ['discord', `discord:${GUILD_1}`, false],
      ['discord', `discord:${GUILD_2}`, true]
    ])
  })

  it('enforces dark gate, two-step Link -> Install progression, and the 8-workspace cap', () => {
    const idle = { status: 'idle' as const }
    expect(
      botDiscordSetupStep({ status: 'off' }, idle, {
        doneServer: null,
        atCap: false,
        usedWorkspaces: 0
      })
    ).toEqual({ kind: 'failed', code: BOT_DISCORD_OFF })

    expect(
      botDiscordSetupStep(
        {
          status: 'ready',
          discord: {
            allowed: false,
            canInstall: false,
            accounts: [],
            defaultBotId: null,
            guilds: []
          }
        },
        idle,
        { doneServer: null, atCap: false, usedWorkspaces: 0, repairGuildId: GUILD_1 }
      )
    ).toEqual({ kind: 'failed', code: 'discord_not_allowed' })

    const unlinked = {
      status: 'ready' as const,
      discord: { allowed: true, canInstall: true, accounts: [], defaultBotId: null, guilds: [] }
    }
    expect(
      botDiscordSetupStep(unlinked, idle, { doneServer: null, atCap: false, usedWorkspaces: 0 })
    ).toMatchObject({ kind: 'link' })

    const linked = {
      status: 'ready' as const,
      discord: {
        allowed: true,
        canInstall: true,
        accounts: [{ userId: USER_1, username: 'mchen', displayName: 'Maya Chen' }],
        defaultBotId: null,
        guilds: []
      }
    }
    expect(
      botDiscordSetupStep(linked, idle, { doneServer: null, atCap: false, usedWorkspaces: 0 })
    ).toMatchObject({ kind: 'install', account: { userId: USER_1 }, error: null })
    expect(
      botDiscordSetupStep(
        linked,
        { status: 'failed', error: 'cloud_unreachable' },
        { doneServer: null, atCap: false, usedWorkspaces: 0 }
      )
    ).toMatchObject({ kind: 'install', account: { userId: USER_1 }, error: 'cloud_unreachable' })
    expect(
      botsAnsweringThere(
        [
          sampleEntry({ id: 'active', discordServers: [{ guildId: GUILD_1, guildName: 'Labs' }] }),
          sampleEntry({
            id: 'paused',
            paused: true,
            discordServers: [{ guildId: GUILD_1, guildName: 'Labs' }]
          }),
          sampleEntry({ id: 'none' })
        ],
        { source: 'discord', username: 'mchen' }
      ).map((entry) => entry.id)
    ).toEqual(['active'])

    const nearCap = sampleEntry({
      linearWorkspaces: [
        { workspaceId: 'l1', workspaceName: 'L1', urlKey: 'l1' },
        { workspaceId: 'l2', workspaceName: 'L2', urlKey: 'l2' },
        { workspaceId: 'l3', workspaceName: 'L3', urlKey: 'l3' }
      ],
      github: {},
      discordServers: [{ guildId: GUILD_1, guildName: 'Northstar Labs' }]
    })
    // 3 Linear + 3 active GitHub + 2 Discord (1 server + 1 DM row) = 8 used -> at cap for another server.
    expect(discordWorkspaceCapInfo(nearCap, 3)).toEqual({
      used: 8,
      needed: 1,
      limit: 8,
      atCap: true
    })
    expect(
      botDiscordSetupStep(linked, idle, { doneServer: null, atCap: true, usedWorkspaces: 8 })
    ).toEqual({ kind: 'cap', used: 8, limit: 8 })

    expect(
      findNewlyConnectedDiscordGuild(
        [
          {
            guildId: GUILD_1,
            name: 'Old',
            installed: true,
            joined: true,
            defaultBotId: null,
            connectedAt: 10
          },
          {
            guildId: GUILD_2,
            name: 'New',
            installed: true,
            joined: true,
            defaultBotId: null,
            connectedAt: 20
          }
        ],
        new Set([GUILD_1])
      )?.guildId
    ).toBe(GUILD_2)
    expect(
      withDiscordServer([{ guildId: GUILD_1, guildName: 'Old' }], {
        guildId: GUILD_1,
        guildName: 'New'
      })
    ).toEqual([{ guildId: GUILD_1, guildName: 'New' }])

    const self = sampleEntry({
      id: 'entry-self',
      discordServers: [{ guildId: GUILD_1, guildName: 'Acme Dev' }]
    })
    const otherSameGuild = sampleEntry({
      id: 'entry-other',
      discordServers: [{ guildId: GUILD_1, guildName: 'Acme Dev' }]
    })
    const otherDifferentGuild = sampleEntry({
      id: 'entry-elsewhere',
      discordServers: [{ guildId: GUILD_2, guildName: 'Fieldwork' }]
    })
    expect(discordNeedsHandle(self, [self, otherDifferentGuild], GUILD_1)).toBe(false)
    expect(discordNeedsHandle(self, [self, otherSameGuild], GUILD_1)).toBe(true)
    expect(discordNeedsHandle(self, [self], GUILD_1, 'entry-self')).toBe(false)
    expect(discordNeedsHandle(self, [self], GUILD_1, 'entry-other-computer')).toBe(true)
  })
})
