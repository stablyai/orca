import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { withDiscordResultsPlace, type DiscordChannelsLookup } from './bot-automation-discord-place'

const GUILD = { guildId: '111', guildName: 'Team' }
const BOT: Pick<Bot, 'id' | 'name' | 'discord'> = {
  id: 'b-1',
  name: 'Scout',
  discord: { applicationId: '9', guilds: [GUILD] }
}
const CHANNELS: DiscordChannelsLookup = async () => [
  { id: '222', name: 'reports', kind: 'text' },
  { id: '333', name: 'ideas', kind: 'forum' }
]

describe('a Discord channel as an automation’s results place', () => {
  it('saves a picked channel by its ref, with its server and name', async () => {
    await expect(
      withDiscordResultsPlace(
        BOT,
        { discordChannel: 'https://discord.com/channels/111/222' },
        undefined,
        CHANNELS
      )
    ).resolves.toEqual({
      discordChannel: '222',
      ref: 'discord:111:222',
      label: 'Team › #reports'
    })
  })

  it('leaves other places alone', async () => {
    const slack = { channel: 'C1' }
    await expect(withDiscordResultsPlace(BOT, slack, undefined, CHANNELS)).resolves.toBe(slack)
  })

  it('keeps the saved place without asking the cloud again', async () => {
    const saved = { discordChannel: '222', ref: 'discord:111:222', label: 'Team › #reports' }
    const never: DiscordChannelsLookup = async () => {
      throw new Error('asked')
    }
    await expect(
      withDiscordResultsPlace(BOT, { discordChannel: '222', ref: 'discord:111:222' }, saved, never)
    ).resolves.toBe(saved)
  })

  it.each([
    ['a server the bot is not in', 'discord:999:222', "isn't in that Discord server"],
    ['a message link', 'https://discord.com/channels/111/222/444', 'by its link'],
    ['a forum', 'discord:111:333', 'forum channel'],
    ['a channel it can’t see', 'discord:111:555', "can't see that channel"]
  ])('refuses %s', async (_case, value, words) => {
    await expect(
      withDiscordResultsPlace(BOT, { discordChannel: value }, undefined, CHANNELS)
    ).rejects.toThrow(words)
  })

  it('refuses a channel the server’s limits leave out, even one saved before', async () => {
    const limited = {
      ...BOT,
      discord: { applicationId: '9', guilds: [{ ...GUILD, channels: [{ id: '7', name: 'ops' }] }] }
    }
    const saved = { discordChannel: '222', ref: 'discord:111:222', label: 'Team › #reports' }
    await expect(withDiscordResultsPlace(limited, saved, saved, CHANNELS)).rejects.toThrow(
      'Channels it answers in'
    )
  })

  it('refuses while the cloud can’t read the server', async () => {
    await expect(
      withDiscordResultsPlace(
        BOT,
        { discordChannel: 'discord:111:222' },
        undefined,
        async () => null
      )
    ).rejects.toThrow("couldn't read")
  })
})
