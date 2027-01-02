// `orca automations trigger-options`: each source's events and the filters an --on rule takes.
import { GITHUB2_EVENT_KINDS } from '../../shared/automation-github-triggers'
import {
  AUTOMATION_EVENT_KINDS,
  isLocalChatTrigger,
  type AutomationEventSource,
  type ConnectorEventSource
} from '../../shared/automation-event-triggers'
import {
  botEventSources,
  signedOutTriggerOptionsNote,
  type BotConnectors
} from '../../shared/bot-event-sources'
import { CONNECTOR_SOURCE_NAMES } from '../../shared/connectors/external-conversation-link'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { RuntimeClientError } from '../runtime/connection/types'
import * as own from './automation-own-trigger-spec'
import { offeredEvents } from './automation-offered-events'
import { RUN_TRIGGER_OPTION } from './automation-workflow-run-spec'
import {
  EVENT_WORDS,
  PLACE_WORDS,
  SOURCE_NOTES,
  SUBJECT_WORDS,
  WORKFLOW_WAIT_RECIPE
} from './automation-event-words'
import { WEBHOOK_TRIGGER_OPTIONS } from '../webhooks/webhook-trigger-spec'
import { GOOGLE_TRIGGER_OPTIONS } from '../google/google-event-trigger-spec'
import { FLEET_TRIGGER_OPTIONS } from '../fleet/fleet-event-trigger-spec'
import { GOOGLE_EVENT_SOURCES } from '../../shared/automation-google-triggers'

// Webhooks and Teams are offered only for a bot whose host's Orca Cloud takes them.
const ALL_SOURCES: readonly AutomationEventSource[] = [
  'slack',
  'github',
  'linear',
  'lark',
  'telegram',
  'teams',
  ...GOOGLE_EVENT_SOURCES,
  'fleet',
  'webhook'
]

function isKnownSource(raw: string): raw is AutomationEventSource {
  return ALL_SOURCES.some((source) => source === raw)
}

export function offeredEventSources(
  only?: AutomationEventSource,
  bot?: BotConnectors
): readonly AutomationEventSource[] {
  const offered = ALL_SOURCES.filter(
    (source) =>
      (source !== 'webhook' || bot?.webhooks === true) &&
      (source !== 'teams' || bot?.teamsEvents === true)
  )
  return only ? offered.filter((source) => source === only) : offered
}

/** Each source's events and filters, for `orca automations trigger-options`; with a bot, only its connectors' in full. */
export function formatAutomationTriggerOptions(
  only?: AutomationEventSource,
  bot?: BotConnectors
): string {
  const heard = bot ? botEventSources(bot) : undefined
  const sources = offeredEventSources(only, bot).map((source) => {
    if (source === 'webhook') {
      return WEBHOOK_TRIGGER_OPTIONS
    }
    if (source === 'fleet') {
      return FLEET_TRIGGER_OPTIONS
    }
    if (source === 'gmail' || source === 'calendar') {
      return bot && !heard?.includes(source)
        ? `${source}: none of these start ${bot.name}: Google is off for it. Its owner can turn it on with \`orca google bot ${quoteCliCommandArgument(bot.name)} --on\`.`
        : GOOGLE_TRIGGER_OPTIONS[source]
    }
    if (bot && !heard?.includes(source)) {
      return missingConnectorLine(source, bot)
    }
    return connectorTriggerOptions(source, bot)
  })
  // A bot reads "you" as itself.
  return [
    '"You" below is the bot\'s owner.',
    ...(bot
      ? [
          "First run `orca bot connectors`: it lists each workspace the bot is in (and each Linear workspace's teams) as refs for in=, and `orca slack find <name>` finds one Slack channel by name (if it isn't found, ask your owner for the channel or to invite you instead of creating with an unverified `#name`). A workspace ref listens anywhere in that workspace; when the bot is in more than one, ask which."
        ]
      : []),
    ...(bot?.cloudSignedOut ? [signedOutTriggerOptionsNote(bot)] : []),
    ...sources,
    "Besides these, only a time starts one: `--trigger` for a schedule, or `--once --by <ISO time>` alone for a one-time reminder (\"in 10 minutes\"; take the time from `date` with the UTC offset in effect at the target time, as daylight saving may differ from today's). Without `--by`, an `--once` wait wakes on the event or once after 7 days if nothing came (tell whoever asked). When you create or edit an automation, tell whoever asked where it runs (a new conversation, this chat, or Home Chat) and where its results go. For an event that isn't listed, tell your owner instead of polling for it on a schedule. This list grows as connectors and Orca update: run this again before saying an event can't start one.",
    "A run gets your prompt, then the event: its source, kind and time; for Slack, the channel id and message ts (and thread ts in a thread); for Feishu / Lark and Telegram, the message's ref; then, quoted, who did it, where, a link and the text. With --results-to thread (the default when only these events start it), the run answers in the event's thread: `orca bot reply` posts there, and so does its final message. `orca skills get orca-cli --reference automations` has each source's fields."
  ].join('\n\n')
}

/** The line for a source whose connector the bot doesn't have, with how to get it. */
function missingConnectorLine(source: ConnectorEventSource, bot: BotConnectors): string {
  const name = CONNECTOR_SOURCE_NAMES[source]
  const add =
    isLocalChatTrigger({ source }) || source === 'teams'
      ? "its owner adds it under Connectors in the bot's settings"
      : `\`orca bot connectors --offer ${source}\` shows its owner a Connect card`
  return `${source}: none of these start ${bot.name}, which has no ${name} connector (${add}): ${AUTOMATION_EVENT_KINDS[source].map((event) => `${source}.${event}`).join(', ')}`
}

/** One connector's events, and the filters an --on rule takes for them. */
function connectorTriggerOptions(source: ConnectorEventSource, bot?: BotConnectors): string {
  const words: Record<string, string> = EVENT_WORDS[source]
  // GitHub's newer events and label=, and finished workflow runs, only where this bot's Orca Cloud
  // sends them.
  const older = source === 'github' && bot !== undefined && bot.githubEvents2 !== true
  const workflows = source === 'github' && (bot === undefined || bot.githubWorkflows === true)
  return [
    `${source}:`,
    ...offeredEvents(source, bot).map((event) => `  ${source}.${event}  when ${words[event]}`),
    `  in=<places>  only in these ${PLACE_WORDS[source]}, comma-separated`,
    ...(source === 'lark' ? [] : [`  subject=<one>  only ${SUBJECT_WORDS[source]}`]),
    '  contains="<text>"  only when the text contains this (any case)',
    source === 'slack'
      ? "  from=<people>  only these people, bots or apps: @name or their id, comma-separated; any person by default (another bot's or app's posts start a rule only when from= names it)"
      : '  from=<people>  only these people: @name or their id, comma-separated; anyone by default',
    '  except=<people>  never these people (a shared service account, say): @name or their id, comma-separated; with from=, those from= names but these',
    ...(source === 'github'
      ? [
          own.OWN_TRIGGER_OPTION,
          ...(older ? [] : ['  label=<name>  github.labeled only: only this label (any case)']),
          ...(workflows ? [RUN_TRIGGER_OPTION] : [])
        ]
      : []),
    ...(source === 'linear'
      ? [
          '  project=<projects>  only issues in these projects: a project name or id (or a ref), comma-separated'
        ]
      : []),
    ...(source === 'slack'
      ? ['  on=mine  slack.reaction only: only reactions on your own messages']
      : []),
    ...(SOURCE_NOTES[source] ? [`  ${SOURCE_NOTES[source]}`] : []),
    ...(workflows ? [`  ${WORKFLOW_WAIT_RECIPE}`] : []),
    ...(older
      ? [
          `  ${bot?.name ?? 'This bot'}'s Orca Cloud doesn't send ${GITHUB2_EVENT_KINDS.map((event) => `github.${event}`).join(', ')} or label= yet: to follow a pull request, wait on github.ci_failed, pr_merged, review, review_comment and comment until it updates.`
        ]
      : [])
  ].join('\n')
}

export function parseAutomationEventSource(
  raw: string | undefined
): AutomationEventSource | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!isKnownSource(raw)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--source must be one of ${ALL_SOURCES.filter((source) => source !== 'teams').join(', ')}`
    )
  }
  return raw
}
