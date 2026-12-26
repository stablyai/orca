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
import {
  getOptionalPromptFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { BOT_AGENTS } from '#shared/bots/bot-agents'
import { errorMessage } from '#shared/errors/error-message'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import type { AgentSendResult } from '#shared/agent-conversations/agent-conversation-contracts'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import {
  formatBotChats,
  formatBotChatsClose,
  type BotChatsCloseResult,
  type BotChatsResult
} from './bot-chats-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { formatBotAsks, type BotAsksResult } from './bot-asks-format'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { orcaCloudNeedsSignIn } from '../../shared/bots/hosts/host-orca-sign-in'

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

function promptSendError(
  error: unknown,
  sessionId: string,
  serverFlag: string | undefined
): RuntimeClientError {
  const cause =
    error instanceof RuntimeClientError
      ? error
      : new RuntimeClientError('runtime_error', errorMessage(error))
  const data: Record<string, unknown> = {
    ...(cause.data && typeof cause.data === 'object' ? cause.data : {}),
    sessionId
  }
  // Replaying the combined command could start another chat and send twice.
  delete data.originalCommand
  const requestId = data.orchestrationRequestId
  const chatId = `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
  const server = serverFlag ? ` ${serverFlag}` : ''
  const next =
    typeof requestId === 'string'
      ? `Check the chat with \`orca agent read ${chatId}${server}\`, or repeat only the prompt with \`orca agent send ${chatId} <text> --retry-request ${requestId}${server}\`, which never sends it twice.`
      : `Check the chat with \`orca agent read ${chatId}${server}\` before sending again.`
  const message = `Chat ${chatId} started, but prompt delivery could not be confirmed. ${cause.message} ${next}`
  if (cause instanceof RuntimeRpcFailureError) {
    return new RuntimeRpcFailureError({
      ...cause.response,
      error: { ...cause.response.error, message, data }
    })
  }
  return new RuntimeClientError(cause.code, message, data)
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
      excludeWorkers: true,
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(flags.has('all') ? { all: true } : {})
    })
    printResult(result, json, (value) => formatBotChats(value, followUpServerFlag(flags)))
  },
  'bot asks': async ({ client, json }) => {
    const botToken = readInjectedBotToken()
    const result = await callBots<BotAsksResult>(client, 'bots.asks', botToken ? { botToken } : {})
    printResult(result, json, (value) => formatBotAsks(value))
  },
  'bot chats new': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const prompt = getOptionalPromptFlag(flags)
    const agent = getPresentStringFlag(flags, 'agent')
    if (agent !== undefined && !BOT_AGENTS.some((known) => known === agent)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown --agent ${agent}. A bot can run on: ${BOT_AGENTS.join(', ')}`
      )
    }
    const bot = await findBot(client, selector)
    const started = await callBots<{ sessionId: string }>(client, 'bots.session.start', {
      botId: bot.id,
      ...(agent ? { agent } : {})
    })
    const id = started.result.sessionId.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? started.result.sessionId
      : `${ORCA_SESSION_ADDRESS_PREFIX}${started.result.sessionId}`
    const chat = `Started a new chat with ${bot.name}: ${id}`
    if (!prompt) {
      printResult(started, json, () => chat)
      return
    }
    const sessionId = id.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    const sent = await client
      .call<AgentSendResult>('agent.send', { id, text: prompt })
      .catch((error: unknown) => {
        throw promptSendError(error, sessionId, followUpServerFlag(flags))
      })
    if (sent.result.status === 'refused') {
      throw new RuntimeClientError(
        sent.result.code,
        `${sent.result.message} The chat ${id} was started, but the prompt was not sent.`,
        { sessionId }
      )
    }
    const { requestId } = sent.result.receipt
    printResult(
      { ...started, result: { ...started.result, requestId } },
      json,
      () => `${chat}\nPrompt accepted. Request ID: ${requestId}`
    )
  },
  'bot chats close': async ({ flags, client, json }) => {
    const chatIds = getRepeatedStringFlag(flags, 'chat')
    if (chatIds.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Missing <chat-id>')
    }
    const bot = getPresentStringFlag(flags, 'bot')
    const result = await callBots<BotChatsCloseResult>(client, 'bots.chats.close', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chatIds
    }).catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca cannot close chats yet. Update Orca and try again.'
        )
      }
      throw error
    })
    if (result.result.chats.some((chat) => chat.status === 'refused')) {
      process.exitCode = 1
    }
    printResult(result, json, formatBotChatsClose)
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
      opensRoom?: boolean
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
        `${value.focused ? 'Opened and focused' : 'Opened'} ${value.title ? JSON.stringify(value.title) : value.chatId}${value.opensRoom ? '' : ` in ${value.bot}'s tabs`}.`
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
