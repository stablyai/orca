import { randomUUID } from 'node:crypto'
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
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { rejectNonlocalSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import { isReplyLost, isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { formatBotChats, formatBotChatsClose } from './bot-chats-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { formatBotAsks } from './bot-asks-format'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { callBots, findBot } from './bot-client'

export { callBots, findBot }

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
  'bot group-thread create': async ({ flags, client, json }) => {
    rejectNonlocalSelectionFlags(
      flags,
      'bot group threads. Run on the computer that owns the group.'
    )
    const group = getRequiredStringFlag(flags, 'group')
    const title = getRequiredStringFlag(flags, 'title').trim()
    if (!group.trim() || !title) {
      throw new RuntimeClientError('invalid_argument', '--group and --title must contain text.')
    }
    if (readInjectedBotToken()) {
      throw new RuntimeClientError(
        'invalid_argument',
        "Run this command from the group owner's local terminal."
      )
    }
    const explicitRequestId = getPresentStringFlag(flags, 'request-id')
    const requestId = explicitRequestId ?? randomUUID()
    const result = await callBots(client, 'bots.groups.createThread', {
      // Older hosts require group. Omit it so they cannot resolve a retry by name.
      ...(explicitRequestId === undefined ? { group: group.trim() } : { groupId: group }),
      title,
      requestId
    }).catch((error: unknown) => {
      if (
        isReplyLost(error) ||
        (error instanceof RuntimeClientError &&
          !isRequestUnsent(error) &&
          ['runtime_unavailable', 'invalid_runtime_response'].includes(error.code))
      ) {
        throw new RuntimeClientError(
          error.code,
          `${error.message} The thread may already exist. Retry only with the original group ID in --group, the original --title and --request-id ${requestId}.`,
          {
            requestId,
            nextSteps: [
              'Stop if you cannot confirm the original group ID. Another group may now have that name.'
            ]
          }
        )
      }
      throw error
    })
    printResult(
      result,
      json,
      (value) =>
        `Thread ${JSON.stringify(value.title)} (${value.threadId}) in group ${value.groupId}.`
    )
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
