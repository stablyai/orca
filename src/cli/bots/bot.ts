import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_ROSTER_COMMANDS,
  type BotRosterClient,
  type BotRosterEntry,
  formatBotRosterEntry,
  formatPairedClient,
  formatUnreachableBotServer
} from '../../shared/bot-roster'
import type { BotConnectors } from '../../shared/bot-event-sources'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { formatBotChats, type BotChatsResult } from './bot-chats-format'
import { formatBotAsks, type BotAsksResult } from './bot-asks-format'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { orcaCloudNeedsSignIn } from '../../shared/bots/host-orca-sign-in'

export function formatBot(bot: Bot): string {
  return `${bot.name} (${bot.agent}${bot.paused ? ', paused' : ''})  id: ${bot.id}`
}

export function callBots<TResult>(
  client: HandlerContext['client'],
  method: string,
  params?: Record<string, unknown>
) {
  // An absent params key, not `undefined`, keeps a params-less method's request shape.
  return params === undefined ? client.call<TResult>(method) : client.call<TResult>(method, params)
}

/** bots.list; webhooks says whether the host's Orca Cloud takes webhooks, absent without one;
 *  connectorStatus 'signed-out' or 'needs-sign-in' that the host isn't signed in to Orca Cloud. */
export type BotsListResult = {
  bots: Bot[]
  webhooks?: boolean
  threadReplies: boolean
  githubEvents2?: boolean
  githubWorkflows?: boolean
  githubCiFinished?: boolean
  connectorStatus?: string
  /** The host's name when it is a headless Orca server; null with a window; absent from an older host. */
  signInServer?: string | null
}

/** The bot, with what its host's Orca Cloud takes. */
export type HostBot = Bot &
  Pick<
    BotConnectors,
    | 'webhooks'
    | 'cloudSignedOut'
    | 'signInServer'
    | 'githubEvents2'
    | 'githubWorkflows'
    | 'githubCiFinished'
  > & {
    threadReplies: boolean
  }

/** The bot named by id or name (any case), with what its host's Orca Cloud takes. */
export async function findBot(
  client: HandlerContext['client'],
  selector: string
): Promise<HostBot> {
  const { result } = await callBots<BotsListResult>(client, 'bots.list')
  const key = selector.toLowerCase()
  const bot =
    result.bots.find((entry) => entry.id === selector) ??
    result.bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
  }
  return {
    ...bot,
    webhooks: result.webhooks,
    threadReplies: result.threadReplies,
    githubEvents2: result.githubEvents2 === true,
    githubWorkflows: result.githubWorkflows === true,
    githubCiFinished: result.githubCiFinished === true,
    cloudSignedOut: orcaCloudNeedsSignIn(result.connectorStatus),
    ...(result.signInServer !== undefined ? { signInServer: result.signInServer } : {})
  }
}

export const BOT_HANDLERS: Record<string, CommandHandler> = {
  'bot new-chat': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots<{ sessionId: string | null }>(client, 'bots.chat.reset', {
      ...callerChat(),
      ...(botId ? { botId } : {})
    })
    printResult(result, json, () => 'Started a new Home Chat. The old one stays in history.')
  },
  'bot memory forget': async ({ flags, client, json }) => {
    const fact = getOptionalStringFlag(flags, 'fact')
    if (!fact) {
      throw new RuntimeClientError('invalid_argument', 'Missing --fact')
    }
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots<{ forgot: boolean }>(client, 'bots.memory.forget', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      fact
    })
    if (!result.result.forgot) {
      throw new RuntimeClientError(
        'invalid_argument',
        'No line in MEMORY.md states that fact. Pass its words as the line has them.'
      )
    }
    printResult(result, json, () => 'Forgot it.')
  },
  'bot chats': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots<BotChatsResult>(client, 'bots.chats', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(flags.has('all') ? { all: true } : {})
    })
    printResult(result, json, (value) => formatBotChats(value))
  },
  'bot asks': async ({ client, json }) => {
    const botToken = readInjectedBotToken()
    const result = await callBots<BotAsksResult>(client, 'bots.asks', botToken ? { botToken } : {})
    printResult(result, json, (value) => formatBotAsks(value))
  },
  'bot chats targets': async ({ client, json }) => {
    const { readInstalledAgents } = await import('../agents/installed-agents.js')
    const [
      {
        result: { agents, settings }
      },
      response
    ] = await Promise.all([
      readInstalledAgents(client),
      callBots<{ chats: unknown[] }>(client, 'bots.chatTargets', {})
    ])
    const available = agents.filter(
      (id) => isNativeChatAgent(id) && !settings?.disabledTuiAgents?.includes(id)
    )
    const result = { ...response, result: { ...response.result, agents: available } }
    printResult(result, json, (value) => JSON.stringify(value.chats, null, 2))
  },
  'bot chats stage': async ({ client, flags, json }) => {
    const result = await callBots<{ status: string; retainedOptions?: number }>(
      client,
      'bots.chatTargets',
      {
        change: {
          sessionId: getPresentStringFlag(flags, 'chat'),
          revision: getPresentStringFlag(flags, 'revision'),
          scope: getPresentStringFlag(flags, 'scope'),
          agent: getPresentStringFlag(flags, 'agent'),
          model: getPresentStringFlag(flags, 'model'),
          effort: getPresentStringFlag(flags, 'effort')
        }
      }
    )
    printResult(result, json, (value) =>
      value.retainedOptions
        ? `${value.status} · Chats keeping their existing model or effort: ${value.retainedOptions}`
        : value.status
    )
  },
  'bot chats open': async ({ flags, client, json }) => {
    const chatId = getOptionalStringFlag(flags, 'chat')
    if (!chatId) {
      throw new RuntimeClientError('invalid_argument', 'Missing <chat-id>')
    }
    // The host resolves the name, so no bot's waits and items are built just to find one.
    const bot = getPresentStringFlag(flags, 'bot')
    const result = await callBots<{
      bot: string
      chatId: string
      title: string | null
      focused: boolean
    }>(client, 'bots.chats.open', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chatId,
      ...(flags.has('focus') ? { focus: true } : {})
    })
    printResult(
      result,
      json,
      (value) =>
        `${value.focused ? 'Opened and focused' : 'Opened'} ${value.title ? JSON.stringify(value.title) : value.chatId} in ${value.bot}'s tabs.`
    )
  },
  'bot list': async ({ client, json }) => {
    const callerTerminalHandle = process.env.ORCA_TERMINAL_HANDLE?.trim() || undefined
    const result = await client.call<{
      bots: BotRosterEntry[]
      unreachable?: { name: string }[]
      clients?: BotRosterClient[]
    }>('bots.roster', {
      ...callerChat(),
      ...(callerTerminalHandle ? { callerTerminalHandle } : {}),
      allComputers: true
    })
    printResult(result, json, (value) => {
      const unreachable = (value.unreachable ?? []).map((server) =>
        formatUnreachableBotServer(server.name)
      )
      // Computers paired to this Orca: a server's agents reach their bots with --on-client.
      const clients = (value.clients ?? []).map(formatPairedClient)
      return value.bots.length === 0
        ? [
            clients.length > 0 ? 'No bots on this computer.' : 'No bots.',
            ...unreachable,
            ...clients
          ].join('\n\n')
        : [
            ...value.bots.map(formatBotRosterEntry),
            ...unreachable,
            ...clients,
            '',
            BOT_ROSTER_COMMANDS
          ].join('\n\n')
    })
  }
}
