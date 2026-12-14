import { useTranslate } from '@/i18n/use-translate'
import { botHostHas, useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_CONNECTORS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ComponentType } from 'react'
import { useSyncExternalStore } from 'react'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { IMESSAGE_HOST_CAPABILITY } from '../../../../../shared/connector-imessage-contract'
import { MessageCircle, Webhook } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useBotDiscord } from '@/lib/bot-discord-state'
import { useBotGitHub } from '@/lib/bot-github-state'
import { useBotDingTalk } from '@/lib/bot-dingtalk-state'
import { useBotLark } from '@/lib/bot-lark-state'
import { useBotLinear } from '@/lib/bot-linear-state'
import { imessageState } from '@/lib/bot-imessage-state'
import { useBotTelegram } from '@/lib/bot-telegram-state'
import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botSlackApps,
  botTelegramBots,
  type Bot
} from '../../../../../shared/bot-types'
import { localConnectorStartupError } from './bot-connector-status'
import { DiscordIcon } from '../../icons/DiscordIcon'
import { GitHubIcon } from '../../icons/GitHubIcon'
import { GoogleIcon } from '../../icons/GoogleIcon'
import { LarkIcon } from '../../icons/LarkIcon'
import { LinearIcon } from '../../icons/LinearIcon'
import { SlackIcon } from '../../icons/SlackIcon'
import { TelegramIcon } from '../../icons/TelegramIcon'
import { useWebhooksConnector } from '../webhooks/use-webhooks-connector'
import { DingTalkIcon } from '../../icons/DingTalkIcon'

export type BotConnector = {
  id:
    | 'imessage'
    | 'slack'
    | 'discord'
    | 'telegram'
    | 'lark'
    | 'dingtalk'
    | 'google'
    | 'linear'
    | 'github'
    | 'webhooks'
  label: string
  Icon: ComponentType<{ className?: string }>
  /** False shows the connector as "Coming soon"; see useBotConnectorAvailable for Linear and GitHub. */
  available: boolean
  /** link: an account the connector list links. chat: set up by asking the bot in its Chat. */
  add: 'link' | 'chat'
}

/** Where people can reach a bot, in the order every connector list shows them. */
export const BOT_CONNECTORS: readonly BotConnector[] = [
  { id: 'slack', label: 'Slack', Icon: SlackIcon, available: true, add: 'link' },
  { id: 'discord', label: 'Discord', Icon: DiscordIcon, available: true, add: 'link' },
  {
    id: 'telegram',
    get label() {
      return translate('bots.telegram.serviceName', 'Telegram')
    },
    Icon: TelegramIcon,
    available: true,
    add: 'link'
  },
  {
    id: 'lark',
    get label() {
      return translate('bots.lark.service.combined', 'Feishu / Lark')
    },
    Icon: LarkIcon,
    available: true,
    add: 'link'
  },
  {
    id: 'dingtalk',
    get label() {
      return translate('bots.dingtalk.name', 'DingTalk')
    },
    Icon: DingTalkIcon,
    available: true,
    add: 'link'
  },
  { id: 'google', label: 'Google', Icon: GoogleIcon, available: true, add: 'link' },
  { id: 'linear', label: 'Linear', Icon: LinearIcon, available: true, add: 'link' },
  { id: 'github', label: 'GitHub', Icon: GitHubIcon, available: true, add: 'link' },
  {
    id: 'webhooks',
    get label() {
      return translate('bots.webhooks.name', 'Webhooks')
    },
    Icon: Webhook,
    available: true,
    add: 'chat'
  }
]

/** The connectors that link an account, for lists of linked accounts across bots. */
export const ACCOUNT_CONNECTORS = BOT_CONNECTORS.filter((connector) => connector.add === 'link')

type LocalConnectorId = 'telegram' | 'lark' | 'dingtalk'

export function isLocalBotConnector(id: BotConnector['id']): id is LocalConnectorId {
  return id === 'telegram' || id === 'lark' || id === 'dingtalk'
}

export function settingsAccountConnectors(available?: (connector: BotConnector) => boolean) {
  return ACCOUNT_CONNECTORS.filter((entry) => !isLocalBotConnector(entry.id) || available?.(entry))
}

/** Whether an account connector can be added now on the host: Linear, GitHub and Discord also wait for its cloud. */
export function useBotConnectorAvailable(
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): (connector: BotConnector) => boolean {
  const linear = useBotLinear(hostId)
  const github = useBotGitHub(hostId)
  const discord = useBotDiscord(hostId)
  const telegram = useBotTelegram(hostId)
  const lark = useBotLark(hostId)
  const dingtalk = useBotDingTalk(hostId)
  const cloudOn = {
    linear: cloudHasIt(linear.status),
    github: cloudHasIt(github.status),
    // A teammate on a shared bot, or a blocked account, can't set Discord up.
    discord: cloudHasIt(discord.status) && (discord.status !== 'ready' || discord.discord.allowed),
    telegram: localConnectorAvailable(telegram),
    lark: localConnectorAvailable(lark),
    dingtalk: localConnectorAvailable(dingtalk)
  }
  return (connector) =>
    connector.available &&
    connector.add === 'link' &&
    (connector.id === 'linear' ||
    connector.id === 'github' ||
    connector.id === 'discord' ||
    isLocalBotConnector(connector.id)
      ? cloudOn[connector.id]
      : true)
}

/** The same test the bot's Connectors settings use, for connectors a bot's own record shows. */
export function connectorAdded(
  bot: Bot,
  id: BotConnector['id'],
  linkedId = imessageState.read(bot.hostId)?.botId ?? null
): boolean {
  return (
    (id === 'imessage' && linkedId === bot.id) ||
    (id === 'slack' && botSlackApps(bot).length > 0) ||
    (id === 'discord' && botDiscordServers(bot).length > 0) ||
    (id === 'telegram' && botTelegramBots(bot).length > 0) ||
    (id === 'lark' && botLarkApps(bot).length > 0) ||
    (id === 'dingtalk' && Boolean(bot.dingtalkApp)) ||
    (id === 'linear' && botLinearWorkspaces(bot).length > 0) ||
    (id === 'github' && bot.github !== null) ||
    (id === 'google' && bot.google === true)
  )
}

/** A computer's line for a connector whose links live on its bots. */
export function botsLinkSummary(bots: readonly Bot[], id: 'discord' | LocalConnectorId): string {
  return bots.some((bot) => connectorAdded(bot, id, null))
    ? translate('settings.bots.slackConnected', 'Connected')
    : id === 'discord'
      ? translate('settings.bots.noDiscordBots', 'No bots on Discord yet')
      : id === 'telegram'
        ? translate('settings.bots.noTelegramBots', 'No bots on Telegram yet')
        : id === 'dingtalk'
          ? translate('settings.bots.noDingTalkBots', 'No bots on DingTalk yet')
          : translate('settings.bots.noLarkBots', 'No bots on Feishu / Lark yet')
}

/**
 * One bot's connectors: which can be added and which it has. Webhooks count once the bot's host
 * answers with its hooks; until then, or with webhooks off, they're not offered.
 */
export function useBotConnectorState(bot: Bot): {
  /** The registry, less webhooks while they aren't offered. */
  catalog: readonly BotConnector[]
  available: (connector: BotConnector) => boolean
  added: (connector: BotConnector) => boolean
} {
  const t = useTranslate()
  const supported = useIMessageSupported(bot.hostId)
  const linkedId = imessageState.useView(bot.hostId, supported)?.botId ?? null
  const catalog: readonly BotConnector[] = supported
    ? [
        ...BOT_CONNECTORS,
        {
          id: 'imessage',
          label: t('bots.imessage.name', 'iMessage'),
          Icon: MessageCircle,
          available: true,
          add: 'link'
        }
      ]
    : BOT_CONNECTORS
  const accountAvailable = useBotConnectorAvailable(bot.hostId)
  const webhooks = useWebhooksConnector(bot)
  // Slack, Linear and GitHub set up on the bot's host; an older one can't from here.
  const setUpHere = useBotHostHas(bot.hostId, BOTS_CONNECTORS_RUNTIME_CAPABILITY)
  return {
    catalog: catalog.filter(
      (connector) =>
        (connector.id !== 'webhooks' || webhooks !== null) &&
        (!isLocalBotConnector(connector.id) || accountAvailable(connector))
    ),
    available: (connector) =>
      connector.id === 'webhooks'
        ? webhooks !== null
        : accountAvailable(connector) && (setUpHere || connector.id === 'google'),
    added: (connector) =>
      connector.id === 'webhooks'
        ? webhooks === 'added'
        : connectorAdded(bot, connector.id, supported ? linkedId : null)
  }
}

function cloudHasIt(status: 'loading' | 'off' | 'ready' | 'failed'): boolean {
  return status === 'ready' || status === 'failed'
}

export function localConnectorAvailable(view: { status: string; error?: string }): boolean {
  return view.status === 'ready' || localConnectorStartupError(view) !== undefined
}

/** The action that adds access to a connected account connector, on its chat card and its row: GitHub's
 *  install page adds repositories or organizations, Slack and Linear another workspace. */
export function connectorAddAccessLabel(id: 'slack' | 'linear' | 'github' | 'discord'): string {
  if (id === 'github') {
    return translate('bots.connectors.addGitHubAccess', 'Add repositories or organizations')
  }
  if (id === 'discord') {
    return translate('bots.connectors.addAnotherServer', 'Add another server')
  }
  return translate('bots.connectors.addAnotherWorkspace', 'Add another workspace')
}

export function useIMessageSupported(hostId: ExecutionHostId) {
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilitiesOrUnknown
  )
  const server = useBotHostHas(hostId, IMESSAGE_HOST_CAPABILITY)
  const supported =
    hostId === LOCAL_EXECUTION_HOST_ID ? local?.includes(IMESSAGE_HOST_CAPABILITY) : server
  return Boolean(supported)
}

export const readIMessageSupported = (hostId: ExecutionHostId) =>
  hostId === LOCAL_EXECUTION_HOST_ID
    ? readLocalRuntimeCapabilitiesOrUnknown()?.includes(IMESSAGE_HOST_CAPABILITY)
    : botHostHas(hostId, IMESSAGE_HOST_CAPABILITY)
