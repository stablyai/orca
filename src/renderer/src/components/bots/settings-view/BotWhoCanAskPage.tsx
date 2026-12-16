// Who can ask the bot, every connector at once: each Slack workspace, Linear workspace, Discord server and GitHub org's own whole list.
import type { Bot, BotDiscordServer, BotLinear } from '../../../../../shared/bot-types'
import type { ConnectorGitHubInstallation } from '../../../../../shared/connector-bot-github-contract'
import { BotNoConnectors } from '../../settings/bots/BotConnectorsSection'
import { type BotConnectorEntry, useBotConnectorEntries } from '../bot-connector-entries'
import { botConnectorTitleText } from '../bot-connector-titles'
import { ACCOUNT_CONNECTORS } from '../bot-connectors'
import { BotWhoCanAskList, type BotWhoCanAskService } from '../BotWhoCanAskList'
import { useDiscordCard } from '../discord/BotDiscordCard'
import { useGitHubCard } from '../github/BotGitHubCard'
import { useLarkWhoCanAsk } from '../lark/use-lark-who-can-ask'
import { useLinearCard } from '../linear/BotLinearCard'
import { useSlackWhoCanAsk } from '../slack/use-slack-who-can-ask'

type PeopleEntry = Extract<
  BotConnectorEntry,
  { kind: 'slack' | 'linear' | 'discord' | 'github' | 'lark' }
>

function LarkPeople({ bot, entry }: { bot: Bot; entry: PeopleEntry & { kind: 'lark' } }) {
  return <ConnectorPeople bot={bot} entry={entry} people={useLarkWhoCanAsk(bot, entry.lark)} />
}

function ConnectorPeople({
  bot,
  entry,
  people
}: {
  bot: Bot
  entry: PeopleEntry
  people: BotWhoCanAskService
}): React.JSX.Element {
  const connector = ACCOUNT_CONNECTORS.find((candidate) => candidate.id === entry.kind)
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
        {connector ? <connector.Icon className="size-3.5 shrink-0" /> : null}
        <span className="min-w-0 truncate">{botConnectorTitleText(entry.title)}</span>
      </h3>
      <div className="rounded-[10px] bg-foreground/[0.035] p-3">
        <BotWhoCanAskList bot={bot} service={people} />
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
      entry.kind === 'github' ||
      entry.kind === 'lark'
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
          case 'lark':
            return <LarkPeople key={entry.key} bot={bot} entry={entry} />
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
