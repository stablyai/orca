import React from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import {
  useBotSettingsAccounts,
  useBotSettingsComputers
} from '@/components/settings/bots/bot-settings-computers'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readBots, setBotConnection, updateBot, useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotDiscord, useBotDiscord } from '@/lib/bot-discord-state'
import { useMaySetBotConnection } from '@/lib/bot-host-status'
import {
  botDiscordServers,
  botMemberKey,
  discordMembersOf,
  type Bot,
  type BotDiscordServer
} from '../../../../../shared/bot-types'
import {
  BOT_DISCORD_GUILD_IN_USE,
  discordGuildDefaultBot
} from '../../../../../shared/connector-bot-discord-contract'
import { connectorAddAccessLabel } from '../connectors/bot-connectors'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { BotHowToAsk } from '../connectors/BotHowToAsk'
import { botErrorMessage } from '../core/bot-presentation'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { useConnectorSetup } from '../connectors/ConnectorSetupDialogs'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { botDiscordErrorMessage, discordHowToAsk } from './bot-discord-copy'
import { DISCORD } from './BotDiscordSetupFlow'
import { useOwnedDiscordSetup } from './DiscordSetupMount'
import { discordCardFace, useDiscordWhoCanAsk } from './use-discord-who-can-ask'

const otherRecordUsesGuild = (bot: Bot, accountBots: readonly Bot[], guildId: string): boolean =>
  accountBots.some(
    (o) =>
      !(o.id === bot.id && o.hostId === bot.hostId) &&
      botDiscordServers(o).some((e) => e.guildId === guildId)
  )

export const notifyDiscordKeptOnOtherComputer = (server: string): void => {
  toast(
    translate(
      'bots.discord.connection.keptOnOtherComputer',
      'Kept {{server}} connected — still used on another computer.',
      { server }
    )
  )
}

export async function removeDiscordServerFromBot(args: {
  bot: Bot
  accountBots: readonly Bot[]
  guildId: string
  saveBot: (
    bot: Bot,
    u: { discordServers: BotDiscordServer[]; removeMembers: ReturnType<typeof botMemberKey>[] }
  ) => Promise<unknown>
  disconnectGuild: (guildId: string) => Promise<{ ok: true } | { ok: false; error: string }>
  refresh: () => Promise<unknown>
}): Promise<{ disconnected: boolean; keptOnOtherComputer: boolean; error: string | null }> {
  const { bot, accountBots, guildId, saveBot, disconnectGuild, refresh } = args
  await saveBot(bot, {
    discordServers: botDiscordServers(bot).filter((e) => e.guildId !== guildId),
    // Only who leaves: the whole list would let back in people taken off elsewhere meanwhile.
    removeMembers: discordMembersOf(bot.members, guildId).map(botMemberKey)
  })
  if (otherRecordUsesGuild(bot, accountBots, guildId)) {
    return { disconnected: false, keptOnOtherComputer: false, error: null }
  }
  const res = await disconnectGuild(guildId)
  await refresh()
  const kept = !res.ok && res.error === BOT_DISCORD_GUILD_IN_USE
  const err = !res.ok && !kept && res.error !== 'not_connected' ? res.error : null
  return { disconnected: !kept && err === null, keptOnOtherComputer: kept, error: err }
}

export function useDiscordCard(bot: Bot, server: BotDiscordServer) {
  const view = useBotDiscord(bot.hostId)
  const face = discordCardFace(server, view, useBotHostLabel(bot.hostId))
  const people = useDiscordWhoCanAsk(bot.hostId, server, face.linked && face.installed)
  return { view, face, people }
}

export function BotDiscordCard(p: {
  bot: Bot
  server: BotDiscordServer
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const { bot, server, title, defaultOpen } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const hostName = useBotHostLabel(bot.hostId)
  const account = useBotSettingsAccounts(useBotSettingsComputers()).find((e) =>
    e.hostIds.includes(bot.hostId)
  )
  const hostSet = new Set(account ? account.hostIds : [bot.hostId])
  const accountBots = useBots().filter((entry) => hostSet.has(entry.hostId))
  const { view, face, people } = useDiscordCard(bot, server)
  const mayRemove = useMaySetBotConnection(bot)
  const openDiscordSetup = useOwnedDiscordSetup(bot)
  const addAccess = useConnectorSetup(bot)
  const place = server.guildName || server.guildId
  const ready = view.status === 'ready' ? view.discord : null
  const liveGuild = ready?.guilds.find((e) => e.guildId === server.guildId)
  const keepConnected = otherRecordUsesGuild(bot, accountBots, server.guildId)
  const defaultId = liveGuild ? discordGuildDefaultBot(liveGuild, ready?.accounts[0]?.userId) : null
  const defaultName = defaultId ? accountBots.find((c) => c.id === defaultId)?.name : null
  const description =
    face.installed && defaultName
      ? `${face.description} · ${t('bots.discord.connection.yourDefaultHere', 'Your default here: {{name}}', { name: defaultName })}`
      : face.description
  const remove = async (): Promise<void> => {
    const vars = { server: place, name: bot.name }
    const ok = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place
      }),
      description: bot.shareViewer
        ? t(
            'bots.discord.connection.removeTeammateNote',
            'People in {{server}} can no longer ask {{name}}, and its Discord people and roles here are cleared.',
            vars
          )
        : keepConnected
          ? t(
              'bots.discord.connection.removeSharedNote',
              'People in {{server}} can no longer ask {{name}}, and its Discord people and roles here are cleared. Your account stays connected in {{server}}; disconnect it in Settings › Bots › Discord if no other computer uses it.',
              vars
            )
          : t(
              'bots.discord.connection.removeLastNote',
              'People in {{server}} can no longer ask {{name}}, and its Discord people and roles here are cleared. Orca disconnects {{server}} from your account and stays in Discord if another Orca account still uses it.',
              vars
            ),
      confirmLabel: t('bots.discord.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    try {
      if (bot.shareViewer) {
        // This bot alone; the server's connection is the owner's.
        await setBotConnection(bot, { source: 'discord', id: server.guildId, on: false })
        return
      }
      const res = await removeDiscordServerFromBot({
        bot: readBots().find((entry) => isSameBot(entry, bot)) ?? bot,
        accountBots,
        guildId: server.guildId,
        saveBot: updateBot,
        disconnectGuild: (guildId) => botDiscordCalls(bot.hostId).disconnect({ guildId }),
        refresh: () => refreshBotDiscord(bot.hostId)
      })
      if (res.keptOnOtherComputer) {
        notifyDiscordKeptOnOtherComputer(place)
      } else if (res.error) {
        const error = botDiscordErrorMessage(res.error, hostName)
        toast.error(
          t(
            'bots.discord.connection.disconnectRetryHint',
            '{{error}} You can retry disconnecting {{server}} in Settings › Bots › Discord.',
            { error, server: place }
          )
        )
      }
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }
  const howToAsk = discordHowToAsk(bot)
  return (
    <BotConnectorRow
      connector={DISCORD}
      name={title ?? 'Discord'}
      description={description}
      status={face.status}
      checking={view.status === 'loading'}
      fix={
        face.status?.tone === 'attention' && !bot.shareViewer
          ? {
              label: t('bots.discord.connection.finishSetup', 'Finish setup'),
              onClick: () => openDiscordSetup(server.guildId)
            }
          : null
      }
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      add={
        ready?.allowed
          ? { label: connectorAddAccessLabel('discord'), onClick: () => addAccess.start('discord') }
          : undefined
      }
      remove={
        mayRemove
          ? {
              label: t('bots.connector.removeFrom', 'Remove from {{place}}…', { place }),
              onSelect: () => void remove()
            }
          : undefined
      }
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <p className="mb-3 text-xs leading-5 text-muted-foreground">
              <BotHowToAsk text={howToAsk} />
            </p>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
    >
      {addAccess.dialogs}
    </BotConnectorRow>
  )
}
