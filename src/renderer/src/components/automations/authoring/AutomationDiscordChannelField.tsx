// The Discord channel a bot automation's results post in: a channel of one of the bot's servers that
// its channel limits there allow. A server with limits lists only those; one without lists its text
// and announcement channels as Orca Cloud reads them, when the picker first opens.
import React, { useState } from 'react'
import { Hash } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import type { Bot, BotDiscordGuild } from '../../../../../shared/bot-types'
import {
  discordResultsAvailability,
  discordResultsChannelOfPlace,
  discordResultsLabel,
  discordResultsRef,
  type DiscordResultsPlace
} from '../../../../../shared/bots/bot-discord-results-place'

type Named = { id: string; name: string }
type GuildChannels = Named[] | 'loading' | 'failed'

// Results are plain messages, which a forum channel doesn't take.
const POSTABLE_KINDS: ReadonlySet<string> = new Set(['text', 'announcement'])

type AutomationDiscordChannelFieldProps = {
  bot: Pick<Bot, 'id' | 'hostId' | 'discord'>
  place: DiscordResultsPlace
  onChange: (place: DiscordResultsPlace) => void
}

export function AutomationDiscordChannelField({
  bot,
  place,
  onChange
}: AutomationDiscordChannelFieldProps): React.JSX.Element {
  const t = useTranslate()
  const guilds = bot.discord?.guilds ?? []
  const [read, setRead] = useState<Record<string, GuildChannels>>({})
  const channelsOf = (guild: BotDiscordGuild): GuildChannels | undefined =>
    guild.channels?.length ? guild.channels : read[guild.guildId]
  const load = (): void => {
    for (const guild of guilds) {
      if (channelsOf(guild) !== undefined) {
        continue
      }
      setRead((current) => ({ ...current, [guild.guildId]: 'loading' }))
      void botDiscordCalls(bot.hostId)
        .guild({ botId: bot.id, guildId: guild.guildId })
        .then((result) => {
          const channels: GuildChannels = result.ok
            ? result.value.channels.filter((channel) => POSTABLE_KINDS.has(channel.kind))
            : 'failed'
          setRead((current) => ({ ...current, [guild.guildId]: channels }))
        })
    }
  }
  const current = discordResultsChannelOfPlace(place)
  const value = current ? discordResultsRef(current) : ''
  const availability = current ? discordResultsAvailability(bot, current) : null
  const unavailable =
    availability === 'left_server'
      ? t(
          'automations.botTarget.discordLeftServer',
          'The bot is no longer in this server, so results aren’t posted. Pick another place.'
        )
      : availability === 'channel_not_allowed'
        ? t(
            'automations.botTarget.discordChannelNotAllowed',
            'The bot no longer answers in this channel, so results aren’t posted. Pick another place.'
          )
        : availability === 'no_discord'
          ? t(
              'automations.botTarget.discordRemoved',
              'The bot has no Discord bot now, so results aren’t posted. Pick another place.'
            )
          : null
  // The saved channel stays listed while it is unavailable or not read yet, so the field shows it.
  const savedListed = guilds.some((guild) => {
    const channels = channelsOf(guild)
    return (
      guild.guildId === current?.guildId &&
      Array.isArray(channels) &&
      channels.some((channel) => channel.id === current.channelId)
    )
  })
  return (
    <>
      <Select
        value={value}
        onOpenChange={(open) => {
          if (open) {
            load()
          }
        }}
        onValueChange={(ref) => {
          for (const guild of guilds) {
            const channels = channelsOf(guild)
            const channel = Array.isArray(channels)
              ? channels.find(
                  (each) =>
                    discordResultsRef({ guildId: guild.guildId, channelId: each.id }) === ref
                )
              : undefined
            if (channel) {
              onChange({
                discordChannel: channel.id,
                ref,
                label: discordResultsLabel(guild.guildName, channel.name)
              })
              return
            }
          }
        }}
      >
        <SelectTrigger
          className="w-full"
          aria-label={t('automations.botTarget.discordChannelLabel', 'Discord channel')}
        >
          {/* The saved label names the server too, which the channel's own row leaves to its group. */}
          <SelectValue
            placeholder={t('automations.botTarget.discordChannelPlaceholder', 'Pick a channel')}
          >
            {value ? (place.label ?? place.discordChannel) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
          {value && !savedListed ? (
            <SelectItem value={value}>{place.label ?? place.discordChannel}</SelectItem>
          ) : null}
          {guilds.map((guild) => {
            const channels = channelsOf(guild)
            return (
              <SelectGroup key={guild.guildId}>
                <SelectLabel>{guild.guildName}</SelectLabel>
                {Array.isArray(channels) ? (
                  channels.map((channel) => {
                    const ref = discordResultsRef({ guildId: guild.guildId, channelId: channel.id })
                    return (
                      <SelectItem key={ref} value={ref}>
                        <Hash className="size-3.5" />
                        {channel.name}
                      </SelectItem>
                    )
                  })
                ) : (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {channels === 'failed'
                      ? t(
                          'automations.botTarget.discordChannelsFailed',
                          'Orca Cloud couldn’t read this server’s channels.'
                        )
                      : t('automations.botTarget.discordChannelsLoading', 'Reading channels…')}
                  </p>
                )}
              </SelectGroup>
            )
          })}
        </SelectContent>
      </Select>
      {unavailable ? <p className="text-xs text-destructive">{unavailable}</p> : null}
    </>
  )
}
