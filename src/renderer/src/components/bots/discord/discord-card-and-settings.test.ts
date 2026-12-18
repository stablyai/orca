import { describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BOT_DISCORD_GUILD_IN_USE } from '../../../../../shared/connector-bot-discord-contract'
import { discordRoleColorHex } from '../bot-connector-people'
import { asMember } from '../BotWhoCanAskPicker'
import { removeDiscordServerFromBot } from './BotDiscordCard'
import { shouldShowDiscordAccountSettings } from './DiscordAccountSettings'
import {
  discordCardFace,
  discordRoleMeta,
  mapDiscordPeopleToFound
} from './use-discord-who-can-ask'

const GUILD_ID = '111111111111111111'
const SECOND_HOST = toRuntimeExecutionHostId('env_second_mac')

function makeRecord(id: string, name: string, overrides: Partial<Bot> = {}): Bot {
  const parsed: Bot = BotSchema.parse({
    id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name,
    folder: name.toLowerCase(),
    folderWorkspaceId: `fw-${id}`,
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    slack: null,
    linear: null,
    github: null,
    google: false,
    members: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
  return { ...parsed, ...overrides }
}

describe('Discord roles, card face, multi-host disconnect, and settings gate', () => {
  it('excludes @everyone, formats role colors, persists kind=role, and flags deleted roles only after load', () => {
    const found = mapDiscordPeopleToFound(GUILD_ID, {
      roles: [
        { id: `&${GUILD_ID}`, name: '@everyone', color: 0, position: 0 },
        { id: '&222222222222222222', name: 'Engineering', color: 0x5865f2, position: 5 },
        { id: '&333333333333333333', name: 'Ops', color: 0x00ff0a, position: 10 },
        { id: '&444444444444444444', name: '  @everyone ', color: 0x112233, position: 1 }
      ],
      people: [
        {
          id: '555555555555555555',
          name: 'Devon Park',
          handle: '@dpark',
          lastSeenAt: 100
        }
      ],
      complete: true
    })

    expect(found.members.map((m) => m.id)).toEqual([
      '&333333333333333333',
      '&222222222222222222',
      '555555555555555555'
    ])
    expect(found.members[0]).toMatchObject({
      id: '&333333333333333333',
      name: '@Ops',
      role: true,
      color: 0x00ff0a
    })

    const stamp = { source: 'discord' as const, workspaceId: GUILD_ID }
    expect(asMember(found.members[0]!, { stamp })).toMatchObject({
      id: '&333333333333333333',
      kind: 'role',
      source: 'discord',
      workspaceId: GUILD_ID
    })
    expect(asMember(found.members[2]!, { stamp }).kind).toBeUndefined()

    expect(discordRoleColorHex(0x5865f2)).toBe('#5865f2')
    expect(discordRoleColorHex(0x00ff0a)).toBe('#00ff0a')
    expect(discordRoleColorHex(0)).toBeNull()
    expect(discordRoleColorHex(undefined)).toBeNull()

    expect(discordRoleMeta('&999999999999999999', null)).toEqual({})
    expect(
      discordRoleMeta('&222222222222222222', [
        { id: '&222222222222222222', name: 'Engineering', color: 0x5865f2, position: 5 }
      ])
    ).toEqual({ color: 0x5865f2, deleted: false })
    expect(
      discordRoleMeta('&999999999999999999', [
        { id: '&222222222222222222', name: 'Engineering', color: 0x5865f2, position: 5 }
      ])
    ).toEqual({ deleted: true })
  })

  it('keeps the account connected when another computer or record on the account still uses the server', async () => {
    const server = { guildId: GUILD_ID, guildName: 'Northstar Labs' }
    const localRecord = makeRecord('entry-a', 'Scout', {
      discordServers: [server],
      members: [
        {
          id: '&222222222222222222',
          name: '@Engineering',
          kind: 'role',
          source: 'discord',
          workspaceId: GUILD_ID
        },
        { id: 'U1', name: 'Slack Person', source: 'slack', workspaceId: 'T1' }
      ]
    })
    const secondHostRecord = stampBotHost(
      SECOND_HOST,
      makeRecord('entry-b', 'Triage', { discordServers: [server] })
    )
    const legacyRecord = makeRecord('entry-c', 'Legacy')

    const saveBot = vi.fn(async () => {})
    const disconnectGuild = vi.fn(async () => ({ ok: true as const }))
    const refresh = vi.fn(async () => {})

    // Another computer on the same account still uses GUILD_ID: never disconnect cloud.
    const keptAcrossHosts = await removeDiscordServerFromBot({
      bot: localRecord,
      accountBots: [localRecord, secondHostRecord, legacyRecord],
      guildId: GUILD_ID,
      saveBot,
      disconnectGuild,
      refresh
    })
    expect(keptAcrossHosts).toEqual({
      disconnected: false,
      keptOnOtherComputer: false,
      error: null
    })
    expect(saveBot).toHaveBeenCalledWith(localRecord, {
      discordServers: [],
      members: [{ id: 'U1', name: 'Slack Person', source: 'slack', workspaceId: 'T1' }]
    })
    expect(disconnectGuild).not.toHaveBeenCalled()

    // Cloud 409 refusal (another unpaired desktop on the account still uses the server) is treated as kept, never an error.
    const keptByCloud409 = await removeDiscordServerFromBot({
      bot: localRecord,
      accountBots: [localRecord, legacyRecord],
      guildId: GUILD_ID,
      saveBot,
      disconnectGuild: async () => ({ ok: false as const, error: BOT_DISCORD_GUILD_IN_USE }),
      refresh
    })
    expect(keptByCloud409).toEqual({
      disconnected: false,
      keptOnOtherComputer: true,
      error: null
    })

    // Removing from the last record across the account disconnects and refreshes.
    const gone = await removeDiscordServerFromBot({
      bot: secondHostRecord,
      accountBots: [secondHostRecord, legacyRecord],
      guildId: GUILD_ID,
      saveBot,
      disconnectGuild,
      refresh
    })
    expect(gone).toEqual({ disconnected: true, keptOnOtherComputer: false, error: null })
    expect(disconnectGuild).toHaveBeenCalledWith(GUILD_ID)
    expect(refresh).toHaveBeenCalledTimes(2)

    // Tolerates not_connected and surfaces other errors for retry in Settings › Discord.
    const alreadyGone = await removeDiscordServerFromBot({
      bot: secondHostRecord,
      accountBots: [secondHostRecord],
      guildId: GUILD_ID,
      saveBot,
      disconnectGuild: async () => ({ ok: false as const, error: 'not_connected' }),
      refresh
    })
    expect(alreadyGone).toEqual({ disconnected: true, keptOnOtherComputer: false, error: null })

    const failed = await removeDiscordServerFromBot({
      bot: secondHostRecord,
      accountBots: [secondHostRecord],
      guildId: GUILD_ID,
      saveBot,
      disconnectGuild: async () => ({ ok: false as const, error: 'cloud_unreachable' }),
      refresh
    })
    expect(failed).toEqual({
      disconnected: false,
      keptOnOtherComputer: false,
      error: 'cloud_unreachable'
    })
  })

  it('computes card face status tones and hides Discord account settings while dark', () => {
    const server = { guildId: GUILD_ID, guildName: 'Northstar Labs' }
    expect(discordCardFace(server, { status: 'off' }, null).status?.tone).toBe('neutral')
    expect(
      discordCardFace(
        server,
        {
          status: 'ready',
          discord: { allowed: true, canInstall: true, accounts: [], defaultBotId: null, guilds: [] }
        },
        null
      ).status?.tone
    ).toBe('attention')
    expect(
      discordCardFace(
        server,
        {
          status: 'ready',
          discord: {
            allowed: true,
            canInstall: true,
            accounts: [
              { userId: '200000000000000001', username: 'mchen', displayName: 'Maya Chen' }
            ],
            defaultBotId: null,
            guilds: [
              {
                guildId: GUILD_ID,
                name: 'Northstar Labs',
                installed: true,
                joined: true,
                defaultBotId: null,
                connectedAt: 100
              }
            ]
          }
        },
        null
      )
    ).toMatchObject({ status: null, linked: true, installed: true })

    expect(shouldShowDiscordAccountSettings({ status: 'off' }, 0)).toBe(false)
    expect(shouldShowDiscordAccountSettings({ status: 'loading' }, 1)).toBe(false)
    expect(shouldShowDiscordAccountSettings({ status: 'failed', error: 'failed' }, 0)).toBe(false)
    expect(shouldShowDiscordAccountSettings({ status: 'failed', error: 'failed' }, 1)).toBe(true)
    expect(
      shouldShowDiscordAccountSettings(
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
        0
      )
    ).toBe(false)
    expect(
      shouldShowDiscordAccountSettings(
        {
          status: 'ready',
          discord: { allowed: true, canInstall: true, accounts: [], defaultBotId: null, guilds: [] }
        },
        0
      )
    ).toBe(true)
  })
})
