// The desktop's reads of a bot's connectors, as the shared list (src/shared/bots/connectors/bot-connector-entries). Settings
// and the bot page's Connectors tab list these rows; Needs you and the tab count the ones that need the owner.
import { useMemo } from 'react'
import { readIMessageSupported, useIMessageSupported } from './bot-connectors'
import type { IMessageCard } from '../../../../../shared/connector-imessage-contract'
import { imessageState } from '@/lib/bot-imessage-state'
import { botTarget, ownBotHost } from '@/lib/bot-hosts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useIsSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { readBotDiscord, useBotDiscord, type BotDiscordView } from '@/lib/bot-discord-state'
import { readBotGitHub, useBotGitHub } from '@/lib/bot-github-state'
import { readBotLark, useBotLark, type BotLarkView } from '@/lib/bot-lark-state'
import { readBotLinear, useBotLinear } from '@/lib/bot-linear-state'
import { readBotSlack, useBotSlack } from '@/lib/bot-slack-state'
import { readBotTeams, useBotTeams, type BotTeamsView } from '@/lib/bot-teams-state'
import { readBotTelegram, useBotTelegram, type BotTelegramView } from '@/lib/bot-telegram-state'
import { readBotWeCom, useBotWeCom, type BotWeComView } from '@/lib/bot-wecom-state'
import { botTeamsCompanies, type Bot } from '../../../../../shared/bot-types'
import {
  botConnectorEntries as sharedBotConnectorEntries,
  type BotConnectorEntry
} from '../../../../../shared/bots/connectors/bot-connector-entries'
import type { BotGitHubView } from '@/lib/bot-github-state'
import type { BotLinearView } from '@/lib/bot-linear-state'
import type { BotSlackView } from '@/lib/bot-slack-state'
import type { GoogleHostView } from '../google/google-connect-client'
import type { ComposioBotView } from '../composio/composio-client'
import { readComposioBot, useComposioBot } from '../composio/composio-client'
import {
  readFinishedTools,
  useBotTools,
  type BotToolsCheck,
  type BotToolsView
} from '../tools/bot-tool-checks'
import { discordCardFace } from '../discord/use-discord-who-can-ask'
import { gitHubCardFace } from '../github/bot-github-card-face'
import { readGoogleHost, useGoogleHost } from '../google/google-connect-client'
import { larkCardFace } from '../lark/bot-lark-card-face'
import { linearCardFace } from '../linear/bot-linear-card-face'
import { slackCardFace } from '../slack/bot-slack-card-face'
import { teamsCardFace } from '../teams/bot-teams-card-face'
import { telegramCardFace } from '../telegram/bot-telegram-card-face'
import { wecomCardFace } from '../wecom/bot-wecom-card-face'
import { botConnectorTitleSeparator } from './bot-connector-titles'
import { translate } from '@/i18n/i18n'

export type {
  BotConnectorEntry,
  ComposioProblem
} from '../../../../../shared/bots/connectors/bot-connector-entries'

/** What the list is built from: the stores each connector's row reads. */
export type BotConnectorSources = {
  slack: BotSlackView
  linear: BotLinearView
  discord?: BotDiscordView
  teams?: BotTeamsView
  telegram?: BotTelegramView
  lark?: BotLarkView
  wecom?: BotWeComView
  github: BotGitHubView
  google: GoogleHostView
  composio: ComposioBotView
  imessage?: IMessageCard | null
  tools: BotToolsView
}

type BotConnectorInventory = {
  entries: BotConnectorEntry[]
  /** Absent rows from these services may still be configured on the host. */
  unresolved: string[]
  /** The apps' first read has not answered yet, so no rows does not mean none. */
  loading: boolean
}

const EMPTY_INVENTORY: BotConnectorInventory = { entries: [], unresolved: [], loading: false }

/**
 * The bot's connector rows in list order; null (no bot shown) reads nothing. Only a shown list
 * checks its apps' sign-ins (`apps`); counts and badges take a check it already ran (`finished`).
 */
export function useBotConnectorEntries(
  bot: Bot | null,
  appsCheck: Extract<BotToolsCheck, 'apps' | 'finished'> = 'finished'
): BotConnectorEntry[] {
  return useBotConnectorInventory(bot, appsCheck).entries
}

export function useBotConnectorInventory(
  bot: Bot | null,
  appsCheck: Extract<BotToolsCheck, 'apps' | 'finished'>
): BotConnectorInventory {
  const shown = bot !== null
  const slack = useBotSlack(bot)
  const hostId = bot?.hostId ?? ownBotHost().hostId
  const linear = useBotLinear(hostId, shown)
  const discord = useBotDiscord(hostId, shown)
  // Asked only for a bot that has a company, so nothing asks for the others.
  const teams = useBotTeams(bot && botTeamsCompanies(bot).length > 0 ? bot : null)
  const supported = useIMessageSupported(hostId)
  const card = imessageState.useView(hostId, shown && supported)
  const imessage = supported && card?.botId === bot?.id ? card : null
  // A shared bot's host refuses these two reads.
  const shared = useIsSharedBotHost(bot?.hostId)
  const telegram = useBotTelegram(hostId, shown && !shared)
  const lark = useBotLark(hostId, shown && !shared)
  const wecom = useBotWeCom(hostId, shown && !shared)
  const github = useBotGitHub(hostId, shown)
  // No bot shown (or one without Google) reads nothing, so the host it would read is only a placeholder.
  const google = useGoogleHost(bot ? botTarget(bot) : ownBotHost().target, bot?.google === true)
  const composio = useComposioBot(bot)
  const { view: tools } = useBotTools(bot, appsCheck)
  // Changes with the UI language, so the translated titles follow a switch.
  const t = useTranslate()
  // The panel header, tab and toggle all read it, so one list per change of its sources.
  return useMemo(() => {
    if (!bot) {
      return EMPTY_INVENTORY
    }
    const unresolved: string[] = []
    if (bot.google && google.status !== 'ready') {
      unresolved.push('google')
    }
    if (bot.github && github.status !== 'ready') {
      unresolved.push('github')
    }
    if (!composio.status || (composio.status.key !== 'none' && !composio.connections)) {
      unresolved.push('composio')
    }
    if (tools.status !== 'ready') {
      unresolved.push('app')
    }
    const entries = botConnectorEntries(
      bot,
      {
        slack,
        linear,
        discord,
        teams,
        telegram,
        lark,
        wecom,
        github,
        google,
        composio,
        tools,
        imessage
      },
      t
    )
    return { entries, unresolved, loading: tools.status === 'loading' }
  }, [
    bot,
    imessage,
    slack,
    linear,
    discord,
    teams,
    telegram,
    lark,
    wecom,
    github,
    google,
    composio,
    tools,
    t
  ])
}

/** The list itself, from the bot and its sources. */
export function botConnectorEntries(
  bot: Bot,
  {
    slack,
    linear,
    discord = { status: 'off' },
    teams = { status: 'off' },
    telegram = { status: 'off' },
    lark = { status: 'off' },
    wecom = { status: 'off' },
    github,
    google,
    composio,
    imessage,
    tools
  }: BotConnectorSources,
  t: Translate = translate
): BotConnectorEntry[] {
  return sharedBotConnectorEntries(bot, {
    imessage,
    slack: (teamId) => {
      const face = slackCardFace(slack, teamId, null)
      return {
        workspace: face.workspace,
        // Can't check (signed in elsewhere aside) is not the owner's to fix.
        needsOwner: face.next !== null && face.next !== 'retry',
        updateNeeded: face.next === 'update'
      }
    },
    linearNeedsOwner: (workspace) =>
      linearCardFace(workspace, linear, null).status?.tone === 'attention',
    discordNeedsOwner: (server) =>
      discordCardFace(server, discord, null).status?.tone === 'attention',
    teamsNeedsOwner: (company) => teamsCardFace(bot, company, teams, null).needsOwner,
    telegramNeedsOwner: (tg) => {
      const tone = telegramCardFace(tg, telegram).status?.tone
      return tone === 'attention'
    },
    larkNeedsOwner: (app) => larkCardFace(app, lark).status?.tone === 'attention',
    wecomNeedsOwner: (link) => wecomCardFace(link, wecom).status?.tone === 'attention',
    github: {
      installations:
        github.status === 'ready' && github.github.account ? github.github.installations : [],
      needsOwner: gitHubCardFace(github, null).status?.tone === 'attention'
    },
    google:
      google.status === 'ready'
        ? { emails: google.google.accounts.map((account) => account.email) }
        : null,
    composio: {
      key: composio.status?.key,
      added: composio.status?.added === true,
      unread: Boolean(composio.error),
      connections: composio.connections?.connections ?? []
    },
    tools:
      tools.status === 'ready' && 'own' in tools.tools
        ? { own: tools.tools.own, problems: tools.problems }
        : null,
    words: {
      webhooks: t('bots.webhooks.name', 'Webhooks'),
      viaComposio: t('bots.composio.viaComposio', 'via Composio'),
      composioApps: t('bots.composio.toolName', 'Composio apps'),
      titleSeparator: botConnectorTitleSeparator()
    }
  })
}

export function readBotConnectorsNeedingOwner(bot: Bot): BotConnectorEntry[] {
  const hostId = bot.hostId
  const card = readIMessageSupported(hostId) ? imessageState.read(hostId) : null
  const entries = botConnectorEntries(bot, {
    imessage: card?.botId === bot.id ? card : null,
    slack: readBotSlack(bot),
    linear: readBotLinear(hostId),
    discord: readBotDiscord(hostId),
    teams: botTeamsCompanies(bot).length > 0 ? readBotTeams(bot) : undefined,
    lark: readBotLark(hostId),
    telegram: readBotTelegram(hostId),
    wecom: readBotWeCom(hostId),
    github: readBotGitHub(hostId),
    google: readGoogleHost(botTarget(bot)),
    composio: readComposioBot(bot),
    tools: readFinishedTools(bot)
  })
  return entries.filter((entry) => entry.needsOwner)
}
