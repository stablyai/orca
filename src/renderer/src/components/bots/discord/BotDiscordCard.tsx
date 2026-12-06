import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { DiscordIcon } from '@/components/icons/DiscordIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botDiscordCalls } from '@/lib/bot-connector-host-calls'
import { botDiscordState, type BotDiscordView, useBotDiscordHost } from '@/lib/bot-discord-state'
import type { Bot, BotDiscordGuild } from '../../../../../shared/bot-types'
import type { ConnectorBotDiscordState } from '../../../../../shared/connector-bot-discord-contract'
import { BotConnectorSection } from '../bot-connector-people'
import { BotConnectorRow } from '../BotConnectorRow'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotHowToAsk } from '../BotHowToAsk'
import { BotWhoCanAskList, type BotWhoCanAskService } from '../BotWhoCanAskList'
import { useBotHostLabel } from '../use-bot-host-label'
import { botDiscordErrorMessage, discordHowToAsk } from './bot-discord-copy'
import { discordCardFace, type DiscordCardFace } from './bot-discord-card-face'
import { BotDiscordSetupDialog } from './BotDiscordSetupDialog'
import { DiscordGuildLimits } from './DiscordGuildLimits'
import { useDiscordWhoCanAsk } from './use-discord-who-can-ask'

function discordOwner(state: ConnectorBotDiscordState): { id: string | null; name: string | null } {
  return state.state === 'ready'
    ? { id: state.ownerUserId ?? null, name: state.ownerName ?? null }
    : { id: null, name: null }
}

/** One Discord row's state and its people, for the row and for Who can ask. */
export function useDiscordCard(
  bot: Bot,
  guild: BotDiscordGuild | null
): { view: BotDiscordView; face: DiscordCardFace; people: BotWhoCanAskService; botName: string } {
  const view = useBotDiscordHost(bot.hostId)
  const hostName = useBotHostLabel(bot.hostId)
  const face = discordCardFace(bot, guild, view, hostName)
  const state = botDiscordState(view, bot.id)
  const people = useDiscordWhoCanAsk(
    bot,
    guild ?? { guildId: '', guildName: '' },
    discordOwner(state),
    face.reachable
  )
  return { view, face, people, botName: state.state === 'ready' ? state.botName : '' }
}

/** Settings › Bots › Connectors › Discord: one server the bot is in, how to ask it there, who can, and where. */
export function BotDiscordCard({
  bot,
  guild,
  title,
  defaultOpen
}: {
  bot: Bot
  /** Null: the bot's Discord bot is not in a server yet. */
  guild: BotDiscordGuild | null
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const hostName = useBotHostLabel(bot.hostId)
  const { view, face, people, botName } = useDiscordCard(bot, guild)
  const [setupOpen, setSetupOpen] = useState<'repair' | 'add' | null>(null)
  const server = guild ? guild.guildName || guild.guildId : null

  const remove = async (): Promise<void> => {
    const place = server ?? 'Discord'
    const confirmed = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place
      }),
      description: guild
        ? t(
            'bots.discord.connection.leaveNote',
            'Its Discord bot leaves {{server}}, and its people and limits there are cleared.',
            { server: place }
          )
        : t(
            'bots.discord.connection.removeNote',
            'Orca Cloud forgets its bot token. The application stays in your Developer Portal.'
          ),
      confirmLabel: t('bots.discord.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const calls = botDiscordCalls(bot.hostId)
    const removed = guild
      ? await calls.leaveGuild({ botId: bot.id, guildId: guild.guildId })
      : await calls.remove({ botId: bot.id })
    if (!removed.ok) {
      toast.error(botDiscordErrorMessage(removed.error, hostName))
    }
  }

  const howToAsk = discordHowToAsk(bot, botName)
  return (
    <BotConnectorRow
      connector={{ id: 'discord', Icon: DiscordIcon }}
      name={title ?? 'Discord'}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      fix={
        face.status?.tone === 'attention'
          ? {
              label: t('bots.discord.connection.finishSetup', 'Finish setup'),
              onClick: () => setSetupOpen('repair')
            }
          : null
      }
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      add={{
        label: t('bots.discord.connection.addServer', 'Add to another server'),
        onClick: () => setSetupOpen('add')
      }}
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
          place: server ?? 'Discord'
        }),
        onSelect: () => void remove()
      }}
      body={
        guild ? (
          <>
            <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
              <p className="mb-4 text-xs leading-5 text-muted-foreground">
                <BotHowToAsk text={howToAsk} />
              </p>
            </BotConnectorSection>
            <BotWhoCanAskList bot={bot} service={people} />
            <DiscordGuildLimits bot={bot} guild={guild} />
          </>
        ) : (
          <p className="mb-4 text-xs leading-5 text-muted-foreground">{face.description}</p>
        )
      }
    >
      <BotDiscordSetupDialog
        bot={bot}
        guildId={setupOpen === 'repair' ? guild?.guildId : undefined}
        open={setupOpen !== null}
        onOpenChange={(open) => setSetupOpen(open ? (setupOpen ?? 'add') : null)}
      />
    </BotConnectorRow>
  )
}
