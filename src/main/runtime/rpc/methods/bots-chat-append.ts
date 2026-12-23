// `bots.chat.append` — appends visible Markdown to a bot chat idempotently without starting a turn,
// entering model history, running hooks, or granting human authority (#46357).

import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatAppend } from '../../../../shared/rpc-contract/bots-params'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { requireStructuredHost, runtimeBotChats } from '../../../bots/bot-chat-session'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import {
  SilentNoticeIdempotencyConflictError,
  writeStructuredAgentSessionSilentNotice
} from '../../../native-chat/agent-session-wire/structured-agent-session-silent-notice'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botChatForOpen } from './bots-chat-reach'

function botNamed(runtime: OrcaRuntimeService, selector: string) {
  runtime.bots.assertEnabled()
  const bots = runtime.bots.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
  }
  return bot
}

/** Agents, plugins, and paired-device agent CLIs cannot append `user`-role bubbles. */
export function assertBotChatAppendAllowed(
  context: Pick<RpcContext, 'caller' | 'plugin' | 'pairedDeviceId'>,
  role: 'user' | 'bot' | 'note',
  callerSessionId?: string
): void {
  if (!context.caller) {
    throw new InvalidArgumentError('Caller identity is required to append to a bot chat.')
  }
  const fromAgentSession = context.pairedDeviceId === undefined && Boolean(callerSessionId)
  const fromRemoteAgent = context.caller.kind === 'paired-device' && context.caller.agent === true
  if (role === 'user' && (context.plugin !== undefined || fromAgentSession || fromRemoteAgent)) {
    throw new InvalidArgumentError(
      'Agents and plugins cannot append user-role messages; use --role note or run from an authorized host script.'
    )
  }
}

export const BOT_CHAT_APPEND_METHOD = defineMethod({
  name: 'bots.chat.append',
  ...notShared('workspace'),
  params: BotChatAppend,
  handler: async (params, context) => {
    const { runtime } = context
    assertBotChatAppendAllowed(context, params.role, params.callerSessionId)
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const rawChat = params.chat.trim()
    let sessionId: string
    if (rawChat.toLowerCase() === 'home') {
      sessionId = await runtimeBotChats(runtime).ensure(bot.id, 'owner')
    } else {
      const chatId = rawChat.startsWith(BOT_CHAT_ID_PREFIX)
        ? rawChat.slice(BOT_CHAT_ID_PREFIX.length)
        : rawChat
      const chat = await botChatForOpen(runtime, bot, chatId)
      if (!chat) {
        throw new InvalidArgumentError(
          `${bot.name} has no chat ${chatId}. \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)} --all\` lists them.`
        )
      }
      sessionId = chat.sessionId
    }
    const host = await requireStructuredHost(runtime)
    try {
      const written = await writeStructuredAgentSessionSilentNotice(host, sessionId, {
        id: params.id,
        role: params.role,
        text: params.text,
        ...(params.label ? { label: params.label } : {})
      })
      return {
        bot: bot.name,
        chat: rawChat.toLowerCase() === 'home' ? 'home' : sessionId,
        sessionId: written.sessionId,
        id: written.id,
        itemId: written.itemId,
        role: written.role,
        deduped: written.deduped
      }
    } catch (error) {
      if (error instanceof SilentNoticeIdempotencyConflictError) {
        throw new InvalidArgumentError(error.message)
      }
      throw error
    }
  }
})
