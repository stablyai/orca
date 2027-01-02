import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choice-values'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import {
  botRosterCommands,
  formatBotRosterEntry,
  formatPairedClient,
  formatUnreachableBotServer
} from '#shared/bot-roster'
import type { CommandHandler } from '../dispatch/dispatch'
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
import { formatBotChats, formatBotChatsClose } from './bot-chats-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { formatBotAsks } from './bot-asks-format'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { callBots, findBot } from './bot-client'

export { callBots, findBot }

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
    const result = await callBots(client, 'bots.chat.reset', {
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
    const result = await callBots(client, 'bots.memory.forget', {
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
    const result = await callBots(client, 'bots.chats', {
      excludeWorkers: true,
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(flags.has('all') ? { all: true } : {})
    })
    printResult(result, json, (value) => formatBotChats(value, followUpServerFlag(flags)))
  },
  'bot asks': async ({ client, json }) => {
    const botToken = readInjectedBotToken()
    const result = await callBots(client, 'bots.asks', botToken ? { botToken } : {})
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
    const result = await callBots(client, 'bots.chats.close', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chatIds
    }).catch((error: unknown) => {
      if (isMethodMissing(error, HOSTS_BEFORE.v1_4_321)) {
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
    const result = await callBots(client, 'bots.chats.open', {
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
    const result = await client.call('bots.roster', {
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
            botRosterCommands(
              botWorkChoiceTexts(
                value.bots.find((bot) => bot.self)?.choices ?? BOT_WORK_CHOICE_DEFAULTS
              )
            )
          ].join('\n\n')
    })
  }
}
