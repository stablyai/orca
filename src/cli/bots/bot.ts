import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import type { Bot } from '../../shared/bot-types'
import {
  botRosterCommands,
  formatBotRosterEntry,
  formatPairedClient,
  formatUnreachableBotServer
} from '../../shared/bot-roster'
import type { BotConnectors } from '../../shared/bot-event-sources'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getRequiredStringFlag,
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
import { orcaCloudNeedsSignIn } from '../../shared/bots/hosts/host-orca-sign-in'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

type BotMethod = Extract<TypedReplyMethod, `bots.${string}`>

/** Pass `Record<string, unknown>` as `Params` where only the host checks what was typed. */
export function callBots<Method extends BotMethod, Params = RpcSendParams<Method>>(
  client: HandlerContext['client'],
  method: Method,
  ...rest: ParamsThen<NoInfer<Params>>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export function callBots<Method extends BotMethod>(
  client: HandlerContext['client'],
  method: Method,
  params?: unknown
) {
  // An absent params key, not `undefined`, keeps a params-less method's request shape.
  return params === undefined
    ? client.call<RpcResultByMethod[Method]>(method)
    : client.call<RpcResultByMethod[Method]>(method, params)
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
    threadReplies: boolean | undefined
  }

/** The bot named by id or name (any case), with what its host's Orca Cloud takes. */
export async function findBot(
  client: HandlerContext['client'],
  selector: string
): Promise<HostBot> {
  const { result } = await callBots(client, 'bots.list')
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
  'bot chats link-workspace': async ({ flags, client, json }) => {
    const chatId = getRequiredStringFlag(flags, 'chat')
    const workspaceId = getRequiredStringFlag(flags, 'workspace')
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const remove = flags.has('remove')
    const response = await callBots(client, 'bots.chats.linkWorkspace', {
      ...callerChat(),
      botId,
      workspaceId,
      chatId,
      remove
    })
    printResult(response, json, ({ changed }) =>
      changed
        ? remove
          ? 'Removed workspace placement.'
          : 'Assigned workspace to chat.'
        : 'Workspace placement already matches.'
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
