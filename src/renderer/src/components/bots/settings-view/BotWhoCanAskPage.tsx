// Who can ask the bot, every connector at once: each workspace's, server's, account's or org's own whole list.
import { Plug } from 'lucide-react'
import type {
  Bot,
  BotDiscordServer,
  BotLarkApp,
  BotLinear,
  BotPluginAccount,
  BotTeamsLink,
  BotTelegramLink,
  BotWeComLink
} from '#shared/bot-types'
import type { ConnectorGitHubInstallation } from '#shared/connector-bot-github-contract'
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
import { usePluginWhoCanAsk } from '../plugin-chat/use-plugin-who-can-ask'
import { useSlackWhoCanAsk } from '../slack/use-slack-who-can-ask'
import { useTeamsWhoCanAsk } from '../teams/use-teams-who-can-ask'
import { useTelegramWhoCanAsk } from '../telegram/use-telegram-who-can-ask'
import { useWeComWhoCanAsk } from '../wecom/use-wecom-who-can-ask'

type PeopleEntry = Extract<
  BotConnectorEntry,
  {
    kind:
      | 'slack'
      | 'linear'
      | 'discord'
      | 'teams'
      | 'telegram'
      | 'lark'
      | 'wecom'
      | 'plugin'
      | 'github'
  }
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
  const Icon =
    entry.kind === 'plugin'
      ? Plug
      : ACCOUNT_CONNECTORS.find((candidate) => candidate.id === entry.kind)?.Icon
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {Icon ? <Icon className="size-3.5 shrink-0" /> : null}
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

function PluginPeople(p: { bot: Bot; entry: PeopleEntry; account: BotPluginAccount }) {
  return (
    <ConnectorPeople bot={p.bot} entry={p.entry} people={usePluginWhoCanAsk(p.bot, p.account)} />
  )
}

function WeComPeople({
  bot,
  entry,
  link
}: {
  bot: Bot
  entry: PeopleEntry & { kind: 'wecom' }
  link: BotWeComLink
}) {
  const people = useWeComWhoCanAsk(
    bot,
    { botWid: link.wecomBotId, ownerWeComUserId: link.ownerWeComUserId, ownerName: link.ownerName },
    Boolean(link.ownerWeComUserId),
    { includeGroups: true }
  )
  return <ConnectorPeople bot={bot} entry={entry} people={people} />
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

export function BotWhoCanAskPage({ bot }: { bot: Bot }): React.JSX.Element {
  const entries = useBotConnectorEntries(bot).filter(
    (entry): entry is PeopleEntry =>
      entry.kind === 'slack' ||
      entry.kind === 'linear' ||
      entry.kind === 'discord' ||
      entry.kind === 'teams' ||
      entry.kind === 'telegram' ||
      entry.kind === 'lark' ||
      entry.kind === 'wecom' ||
      entry.kind === 'plugin' ||
      entry.kind === 'github'
  )
  if (entries.length === 0) {
    return <BotNoConnectors bot={bot} />
  }
  return (
    <>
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
          case 'wecom':
            return <WeComPeople key={entry.key} bot={bot} entry={entry} link={entry.wecom} />
          case 'plugin':
            return <PluginPeople key={entry.key} bot={bot} entry={entry} account={entry.account} />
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
