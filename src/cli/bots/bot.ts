import { BOTS_HOME_HANDOFF_RETRY_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choice-values'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import {
  botRosterCommands,
  formatBotRosterEntry,
  formatPairedClient,
  formatUnreachableBotServer
} from '../../shared/bot-roster'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { formatBotChats, formatBotChatsClose } from './bot-chats-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { formatBotAsks } from './bot-asks-format'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { callBots, findBot } from './bot-client'

export { callBots, findBot }

function parseHostStatusCapabilities(raw: unknown): readonly string[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (!Array.isArray(raw.capabilities)) {
    return null
  }
  const result: string[] = []
  for (let i = 0; i < raw.capabilities.length; i += 1) {
    const entry: unknown = raw.capabilities[i]
    if (typeof entry !== 'string') {
      return null
    }
    result.push(entry)
  }
  return result
}

export const BOT_HANDLERS: Record<string, CommandHandler> = {
  'bot new-chat': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const retry = getPresentStringFlag(flags, 'retry-handoff')
    const params = { ...callerChat(), ...(botId ? { botId } : {}) }
    const result = retry
      ? await client.call('bots.chat.reset', params, {
          requestSelection: {
            // The relayed route reads the host's status on another socket than the reset rides,
            // so a host swapped in between never sees this check and would run it as a new Home.
            separateSocketRefusal:
              'A Home Chat handoff retry cannot be verified through a paired machine’s WSL host. Nothing was sent; run `orca bot new-chat --retry-handoff` inside that WSL host.',
            paramsForStatus: (raw) => {
              const capabilities = parseHostStatusCapabilities(raw)
              if (
                capabilities === null ||
                !capabilities.includes(BOTS_HOME_HANDOFF_RETRY_CAPABILITY)
              ) {
                throw new RuntimeClientError(
                  'incompatible_runtime',
                  'Update Orca on the bot’s host to retry a Home Chat handoff.'
                )
              }
              return { ...params, expectedHomeSessionId: retry, resumeFinalization: true }
            }
          }
        })
      : await callBots(client, 'bots.chat.reset', params)
    printResult(result, json, ({ sessionId, finalizationPending, queueRetained }) => {
      if (finalizationPending) {
        return `The Home Chat handoff is pending. From the new Home Chat, or outside the bot with --bot, run orca bot new-chat --retry-handoff ${sessionId}.${queueRetained ? ' Some queued messages stayed in the previous chat.' : ''}`
      }
      if (queueRetained) {
        return 'The Home Chat is ready. Some queued messages stayed in the previous chat.'
      }
      return retry
        ? 'Finished the Home Chat handoff.'
        : 'Started a new Home Chat. The old one stays in history.'
    })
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
