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
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../shared/agent-launch/environment/structured-session-marker'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { formatBotChats, type BotChatsResult } from './bot-chats-format'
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
  'bot chat-options': async ({ flags, client, json }) => {
    const bot = getRequiredStringFlag(flags, 'bot')
    const model = flags.has('model') ? getRequiredStringFlag(flags, 'model') : undefined
    const effort = flags.has('effort') ? getRequiredStringFlag(flags, 'effort') : undefined
    const callerSessionId = readInjectedAgentSessionId()
    if (
      (callerSessionId || process.env[ORCA_STRUCTURED_SESSION_ENV]) &&
      (client.isRemote || !createChatCallerEvidence(process.env))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Orca cannot verify this agent session on the target host. Run the command from its verified owner Home Chat or an owner shell.'
      )
    }
    const result = await callBots<{
      bot: string
      agent: string
      sessionId: string
      model: string | null
      effort: string | null
      appliesOn?: 'next-turn'
    }>(client, 'bots.chat.options', { callerSessionId, bot, model, effort })
    printResult(result, json, (value) =>
      [
        `${value.bot} Home Chat (${value.agent}, ${value.sessionId})`,
        `Saved model: ${value.model ?? 'unset'}`,
        `Saved effort: ${value.effort ?? 'unset'}`,
        ...(value.appliesOn ? ['Saved for the next turn.'] : [])
      ].join('\n')
    )
  },
  'bot new-chat': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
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
    const selector = getOptionalStringFlag(flags, 'bot')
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
    const selector = getOptionalStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots<BotChatsResult>(client, 'bots.chats', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(flags.has('all') ? { all: true } : {})
    })
    printResult(result, json, (value) => formatBotChats(value))
  },
  'bot chats open': async ({ flags, client, json }) => {
    const chatId = getOptionalStringFlag(flags, 'chat')
    if (!chatId) {
      throw new RuntimeClientError('invalid_argument', 'Missing <chat-id>')
    }
    // The host resolves the name, so no bot's waits and items are built just to find one.
    const bot = getOptionalStringFlag(flags, 'bot')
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
