// Who can ask the bot, every connector at once: each Slack workspace, Linear workspace, Discord server, Telegram bot, Feishu/Lark app and GitHub org's own whole list.
import { useContext, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useBotSettingSaves } from '@/lib/bot-catalog'
import { botSettingSaveKey } from '@/lib/bot-catalog-snapshot'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_ASKS_IN_A_ROW_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIsSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_BOT_ASKS_IN_A_ROW,
  MAX_BOT_ASKS_IN_A_ROW
} from '#shared/bots/core/bot-record-schemas'
import { SettingsControlsOffContext, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'
import { updateBotReporting } from './bot-update-reporting'
import type {
  Bot,
  BotDiscordServer,
  BotLarkApp,
  BotLinear,
  BotTeamsLink,
  BotTelegramLink
} from '../../../../../shared/bot-types'
import type { ConnectorGitHubInstallation } from '../../../../../shared/connector-bot-github-contract'
import { BotNoConnectors } from '../../settings/bots/BotConnectorsSection'
import { type BotConnectorEntry, useBotConnectorEntries } from '../connectors/bot-connector-entries'
import { botConnectorTitleText } from '../connectors/bot-connector-titles'
import { ACCOUNT_CONNECTORS } from '../connectors/bot-connectors'
import { BotWhoCanAskList, type BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { useDiscordCard } from '../discord/BotDiscordCard'
import { useGitHubCard } from '../github/BotGitHubCard'
import { LarkHearAppsNote } from '../lark/LarkHearAppsNote'
import { useLarkWhoCanAsk } from '../lark/use-lark-who-can-ask'
import { useLinearCard } from '../linear/BotLinearCard'
import { useSlackWhoCanAsk } from '../slack/use-slack-who-can-ask'
import { useTeamsWhoCanAsk } from '../teams/use-teams-who-can-ask'
import { useTelegramWhoCanAsk } from '../telegram/use-telegram-who-can-ask'

type PeopleEntry = Extract<
  BotConnectorEntry,
  { kind: 'slack' | 'linear' | 'discord' | 'teams' | 'telegram' | 'lark' | 'github' }
>

function ConnectorPeople({
  bot,
  entry,
  people,
  note
}: {
  bot: Bot
  entry: PeopleEntry
  people: BotWhoCanAskService
  note?: React.ReactNode
}): React.JSX.Element {
  const connector = ACCOUNT_CONNECTORS.find((candidate) => candidate.id === entry.kind)
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {connector ? <connector.Icon className="size-3.5 shrink-0" /> : null}
        <span className="min-w-0 truncate">{botConnectorTitleText(entry.title)}</span>
      </h3>
      <div className="rounded-[10px] bg-foreground/[0.035] p-3">
        <BotWhoCanAskList bot={bot} service={people} />
        {note}
      </div>
    </section>
  )
}

function SlackPeople({
  bot,
  entry
}: {
  bot: Bot
  entry: PeopleEntry & { kind: 'slack' }
}): React.JSX.Element {
  return <ConnectorPeople bot={bot} entry={entry} people={useSlackWhoCanAsk(bot, entry.teamId)} />
}

function LinearPeople({
  bot,
  entry,
  linear
}: {
  bot: Bot
  entry: PeopleEntry
  linear: BotLinear
}): React.JSX.Element {
  return <ConnectorPeople bot={bot} entry={entry} people={useLinearCard(bot, linear).people} />
}

function DiscordPeople(p: { bot: Bot; entry: PeopleEntry; server: BotDiscordServer }) {
  return (
    <ConnectorPeople bot={p.bot} entry={p.entry} people={useDiscordCard(p.bot, p.server).people} />
  )
}

function TeamsPeople(p: { bot: Bot; entry: PeopleEntry; link: BotTeamsLink }) {
  return <ConnectorPeople bot={p.bot} entry={p.entry} people={useTeamsWhoCanAsk(p.bot, p.link)} />
}

function TelegramPeople({
  bot,
  entry,
  link
}: {
  bot: Bot
  entry: PeopleEntry
  link: BotTelegramLink
}): React.JSX.Element {
  return <ConnectorPeople bot={bot} entry={entry} people={useTelegramWhoCanAsk(bot, link)} />
}

function LarkPeople({
  bot,
  entry,
  app
}: {
  bot: Bot
  entry: PeopleEntry
  app: BotLarkApp
}): React.JSX.Element {
  return (
    <ConnectorPeople
      bot={bot}
      entry={entry}
      people={useLarkWhoCanAsk(bot, app)}
      note={<LarkHearAppsNote bot={bot} app={app} className="mt-2 text-xs text-muted-foreground" />}
    />
  )
}

function GitHubPeople({
  bot,
  entry,
  installation
}: {
  bot: Bot
  entry: PeopleEntry
  installation: ConnectorGitHubInstallation | undefined
}): React.JSX.Element {
  return (
    <ConnectorPeople bot={bot} entry={entry} people={useGitHubCard(bot, installation).people} />
  )
}

function BotAskLimit({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const [open, setOpen] = useState(false)
  const busy = useBotSettingSaves().has(botSettingSaveKey(bot, 'botAsksInARow'))
  const title = t('bots.settingsView.botAsks.title', 'Consecutive requests from other bots')
  return (
    <SettingsInsetGroup>
      <SettingsInsetRow
        title={title}
        detail={t(
          'bots.settingsView.botAsks.detail',
          'On Feishu/Lark and Telegram, after this many requests in a conversation, a person must ask next.'
        )}
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            disabled={controlsOff}
            open={open && !busy}
            onOpenChange={(next) => setOpen(next && !busy)}
            value={String(bot.botAsksInARow ?? DEFAULT_BOT_ASKS_IN_A_ROW)}
            onValueChange={(value) => {
              if (busy) {
                return
              }
              const limit = Number(value)
              void updateBotReporting(bot, {
                botAsksInARow: limit === DEFAULT_BOT_ASKS_IN_A_ROW ? null : limit
              })
            }}
          >
            <SelectTrigger
              size="xs"
              aria-label={title}
              aria-disabled={busy || undefined}
              aria-busy={busy}
            >
              <SelectValue />
              {busy && <Loader2 aria-hidden="true" className="size-3 animate-spin" />}
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: MAX_BOT_ASKS_IN_A_ROW }, (_, i) => i + 1).map((limit) => (
                <SelectItem key={limit} value={String(limit)}>
                  {limit === DEFAULT_BOT_ASKS_IN_A_ROW
                    ? t('bots.settingsView.botAsks.default', '{{count}} (default)', {
                        count: limit
                      })
                    : limit}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsInsetGroup>
  )
}

export function BotWhoCanAskPage({ bot }: { bot: Bot }): React.JSX.Element {
  const shared = useIsSharedBotHost(bot.hostId)
  const supportsLimit = useBotHostHas(bot.hostId, BOTS_ASKS_IN_A_ROW_RUNTIME_CAPABILITY)
  const entries = useBotConnectorEntries(bot).filter(
    (entry): entry is PeopleEntry =>
      entry.kind === 'slack' ||
      entry.kind === 'linear' ||
      entry.kind === 'discord' ||
      entry.kind === 'teams' ||
      entry.kind === 'telegram' ||
      entry.kind === 'lark' ||
      entry.kind === 'github'
  )
  if (entries.length === 0) {
    return <BotNoConnectors bot={bot} />
  }
  return (
    <>
      {!shared &&
        supportsLimit &&
        entries.some(({ kind }) => kind === 'lark' || kind === 'telegram') && (
          <BotAskLimit bot={bot} />
        )}
      {entries.map((entry) => {
        switch (entry.kind) {
          case 'slack':
            return <SlackPeople key={entry.key} bot={bot} entry={entry} />
          case 'linear':
            return <LinearPeople key={entry.key} bot={bot} entry={entry} linear={entry.linear} />
          case 'discord':
            return <DiscordPeople key={entry.key} bot={bot} entry={entry} server={entry.discord} />
          case 'teams':
            return <TeamsPeople key={entry.key} bot={bot} entry={entry} link={entry.teams} />
          case 'telegram':
            return <TelegramPeople key={entry.key} bot={bot} entry={entry} link={entry.telegram} />
          case 'lark':
            return <LarkPeople key={entry.key} bot={bot} entry={entry} app={entry.lark} />
          case 'github':
            return (
              <GitHubPeople
                key={entry.key}
                bot={bot}
                entry={entry}
                installation={entry.installation}
              />
            )
        }
      })}
    </>
  )
}
