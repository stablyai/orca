import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  BOT_DISCORD_GUILD_IN_USE,
  BOT_DISCORD_OFF,
  ConnectorDiscordState,
  discordGlobalDefaultBot,
  discordGuildDefaultBot
} from '../../../../shared/connector-bot-discord-contract'
import { botShareDiscordState } from '../../../bots/team-share/bot-share-connector-views'
import { botsCloudClient } from '../../../connector-cloud/bots-cloud-client'
import type { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import type { ConnectorResult } from '../../../connector-cloud/connector-cloud-request'

const GUILD_ID = '100000000000000001'
const USER_A = '200000000000000001'
const USER_B = '200000000000000002'

describe('Discord cloud client, RPC methods, and scoped views', () => {
  it('maps 404 on Discord routes to discord_off and forwards Discord endpoints cleanly', async () => {
    const rawResponses: (
      | { ok: true; raw: unknown }
      | { ok: false; status: number | null; error: string | null; retryAfterMs: number | null }
    )[] = [
      { ok: false, status: 404, error: null, retryAfterMs: null },
      {
        ok: true,
        raw: {
          authorizeUrl: 'https://discord.com/oauth2/authorize?scope=bot',
          expiresAt: 1_900_000_000_000
        }
      },
      { ok: true, raw: undefined },
      { ok: true, raw: undefined },
      { ok: true, raw: { leftGuild: true } },
      { ok: false, status: 409, error: 'some_other_code', retryAfterMs: null },
      { ok: false, status: 409, error: null, retryAfterMs: null },
      { ok: true, raw: undefined },
      { ok: false, status: 404, error: 'not_linked', retryAfterMs: null },
      { ok: false, status: 404, error: null, retryAfterMs: null }
    ]
    const calls: { path: string; body: unknown; method?: string }[] = []
    const call: ConnectorCloud['call'] = async <TSchema extends z.ZodType>(
      path: string,
      body: unknown,
      schema: TSchema,
      options?: Parameters<ConnectorCloud['call']>[3]
    ): Promise<ConnectorResult<z.infer<TSchema>>> => {
      calls.push({ path, body, method: options?.method })
      const next = rawResponses.shift()
      if (!next || !next.ok) {
        return next ?? { ok: false, status: 500, error: 'unexpected', retryAfterMs: null }
      }
      return { ok: true, value: schema.parse(next.raw) }
    }
    const client = botsCloudClient({ call })

    expect(await client.discordState()).toEqual({ ok: false, error: BOT_DISCORD_OFF })
    expect(await client.startDiscordInstall()).toEqual({
      ok: true,
      value: {
        authorizeUrl: 'https://discord.com/oauth2/authorize?scope=bot',
        expiresAt: 1_900_000_000_000
      }
    })
    expect(calls[1]).toEqual({ path: '/v1/connector/discord/install', body: { v: 1 } })

    await client.setDiscordDefaultBot('bot-1', { guildId: GUILD_ID, userId: USER_A })
    expect(calls[2]).toEqual({
      path: `/v1/connector/discord/guilds/${GUILD_ID}/default-bot`,
      body: { v: 1, botId: 'bot-1', userId: USER_A },
      method: 'PUT'
    })

    await client.setDiscordDefaultBot(null)
    expect(calls[3]).toEqual({
      path: '/v1/connector/discord/default-bot',
      body: { v: 1, botId: null },
      method: 'PUT'
    })

    expect(await client.disconnectDiscordGuild(GUILD_ID)).toEqual({
      ok: true,
      value: { leftGuild: true }
    })
    expect(await client.disconnectDiscordGuild(GUILD_ID)).toEqual({
      ok: false,
      error: BOT_DISCORD_GUILD_IN_USE
    })
    expect(await client.disconnectDiscordGuild(GUILD_ID)).toEqual({
      ok: false,
      error: BOT_DISCORD_GUILD_IN_USE
    })

    expect(await client.unlinkDiscord(USER_A)).toEqual({ ok: true, value: undefined })
    expect(calls[7]).toEqual({
      path: `/v1/connector/links/discord/discord.com/${USER_A}`,
      body: undefined,
      method: 'DELETE'
    })
    expect(await client.unlinkDiscord(USER_A)).toEqual({ ok: true, value: undefined })
    expect(await client.unlinkDiscord(USER_A)).toEqual({ ok: false, error: BOT_DISCORD_OFF })
  })

  it('drops malformed entries in Discord state and resolves per-user and fallback defaults', () => {
    const parsed = ConnectorDiscordState.parse({
      allowed: true,
      canInstall: true,
      accounts: [
        { userId: USER_A, username: 'mchen', displayName: 'Maya Chen', defaultBotId: 'bot-1' },
        { userId: 'not-a-snowflake', username: 'bad', displayName: 'Bad' }
      ],
      defaultBotId: 'bot-fallback',
      guilds: [
        {
          guildId: GUILD_ID,
          name: 'Northstar Labs',
          installed: true,
          joined: true,
          defaultBotId: 'bot-1',
          defaultBotByUserId: { [USER_A]: 'bot-1', [USER_B]: 'bot-2' },
          connectedAt: 1_700_000_000_000
        },
        { guildId: 'bad', name: 'Invalid' }
      ]
    })

    expect(parsed.accounts).toHaveLength(1)
    expect(parsed.guilds).toHaveLength(1)
    expect(discordGlobalDefaultBot(parsed, USER_A)).toBe('bot-1')
    expect(discordGlobalDefaultBot(parsed, USER_B)).toBe('bot-fallback')
    expect(
      discordGlobalDefaultBot(
        {
          ...parsed,
          accounts: [{ ...parsed.accounts[0], defaultBotId: null }]
        },
        USER_A
      )
    ).toBeNull()
    expect(discordGuildDefaultBot(parsed.guilds[0], USER_B)).toBe('bot-2')

    const scoped = botShareDiscordState(parsed, 'bot-1')
    expect(scoped.allowed).toBe(false)
    expect(scoped.canInstall).toBe(false)
    expect(scoped.defaultBotId).toBeNull()
    expect(scoped.accounts[0]?.defaultBotId).toBe('bot-1')
    expect(scoped.guilds[0]?.defaultBotByUserId).toEqual({ [USER_A]: 'bot-1', [USER_B]: null })
  })
})
