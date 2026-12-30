import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { BOTS_CHAT_RESET_FIRST_MESSAGE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choice-values'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import {
  botRosterCommands,
  formatBotRosterEntry,
  formatPairedClient,
  formatUnreachableBotServer
} from '#shared/bot-roster'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { readMessageText } from '../chat-apps/chat-app-args'
import { formatBotChats, formatBotChatsClose } from './bot-chats-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { formatBotAsks } from './bot-asks-format'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { callBots, findBot } from './bot-client'

export { callBots, findBot }

/** An older host drops `firstMessage` from bots.chat.reset and would reset without a first message. */
async function requireChatResetFirstMessageSupport(
  client: HandlerContext['client']
): Promise<void> {
  const { runtime } = (await readReachableCliStatus(client)).result
  if (!runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'Orca could not verify that this host starts a new chat with a first message, so nothing was reset. Retry when the host is reachable.'
    )
  }
  if (!runtime.capabilities?.includes(BOTS_CHAT_RESET_FIRST_MESSAGE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot start a new chat with a first message yet, so nothing was reset. Update Orca on that host and try again.'
    )
  }
}

export const BOT_HANDLERS: Record<string, CommandHandler> = {
  'bot new-chat': async ({ flags, client, cwd, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const firstMessage = await readMessageText(flags, cwd, false)
    if (firstMessage !== undefined) {
      await requireChatResetFirstMessageSupport(client)
    }
    const result = await callBots(client, 'bots.chat.reset', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(firstMessage !== undefined ? { firstMessage } : {})
    })
    printResult(result, json, () =>
      firstMessage === undefined
        ? 'Started a new Home Chat. The old one stays in history.'
        : 'Started a new Home Chat with the first message. The old one stays in history.'
    )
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
