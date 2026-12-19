// `orca lark chats|read|post|react`: native bot CLI for Feishu / Lark via the local host connector.
import { randomUUID } from 'node:crypto'
import {
  LARK_POST_FORMATS,
  type LarkCliChatsResult,
  type LarkCliPostResult,
  type LarkCliReadResult,
  type LarkCliReactResult,
  type LarkPostFormat
} from '../../shared/rpc-contract/connectors/lark-cli-params'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'

const LARK_TIMEOUT_MS = 60_000
const NOT_A_BOT_SESSION =
  "This isn't a bot's chat. `orca lark` acts as a bot: run it from a bot's chat or one of its automation runs."

function resolveCallerParams(flags: HandlerContext['flags']): {
  botToken?: string
  appId?: string
} {
  // Mirror `orca slack` and host session verification: only same-host bot sessions carry chat caller evidence.
  if (!createChatCallerEvidence(process.env)) {
    throw new RuntimeClientError('not_a_bot_session', NOT_A_BOT_SESSION)
  }
  const appId = getPresentNonBlankStringFlag(flags, 'app-id')
  const botToken = readInjectedBotToken()
  return {
    ...(botToken ? { botToken } : {}),
    ...(appId ? { appId } : {})
  }
}

function parsePostFormat(flags: HandlerContext['flags']): LarkPostFormat | undefined {
  const raw = getPresentNonBlankStringFlag(flags, 'msg-type')
  if (raw === undefined) {
    return undefined
  }
  const normalized = raw.toLowerCase()
  if (normalized === 'card' || normalized === 'text') {
    return normalized
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--msg-type must be one of: ${LARK_POST_FORMATS.join(', ')}`
  )
}

function formatChats(result: LarkCliChatsResult): string {
  if (result.chats.length === 0) {
    return 'No chats found.'
  }
  const lines = result.chats.map((chat) => `${chat.chatId}  ${chat.name}`)
  if (result.hasMore) {
    lines.push('(more chats available)')
  }
  return lines.join('\n')
}

function formatMessages(result: LarkCliReadResult): string {
  if (result.messages.length === 0) {
    return 'No messages found.'
  }
  const lines = result.messages.map((msg) => {
    const who = msg.senderName ?? msg.senderId ?? msg.senderType ?? 'unknown'
    const thread = msg.threadId ? ` [${msg.threadId}]` : ''
    const body = msg.text.replace(/\s+/g, ' ').trim()
    return `${msg.messageId}${thread}  ${who}: ${body}`
  })
  if (result.hasMore) {
    lines.push('(more messages available)')
  }
  return lines.join('\n')
}

function formatPosted(result: LarkCliPostResult): string {
  const where = result.threadId
    ? ` in thread ${result.threadId}`
    : result.chatId
      ? ` in ${result.chatId}`
      : ''
  return `Posted ${result.messageId}${where}.`
}

export const LARK_HANDLERS: Record<string, CommandHandler> = {
  'lark chats': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const caller = resolveCallerParams(flags)
    const answer = await client.call<LarkCliChatsResult>(
      'lark.chats',
      { ...caller, ...(limit !== undefined ? { limit } : {}) },
      { timeoutMs: LARK_TIMEOUT_MS }
    )
    printResult(answer, json, formatChats)
  },

  'lark read': async ({ flags, client, json }) => {
    const target = getRequiredStringFlag(flags, 'target').trim()
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const caller = resolveCallerParams(flags)
    const answer = await client.call<LarkCliReadResult>(
      'lark.read',
      { ...caller, target, ...(limit !== undefined ? { limit } : {}) },
      { timeoutMs: LARK_TIMEOUT_MS }
    )
    printResult(answer, json, formatMessages)
  },

  'lark post': async ({ flags, client, json, cwd }) => {
    const target = getRequiredStringFlag(flags, 'target').trim()
    const inThread = flags.get('in-thread') === true
    if (inThread && target.startsWith('oc_')) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--in-thread only applies when replying to a message id (om_...) or thread id (omt_...).'
      )
    }
    const format = parsePostFormat(flags)
    // Verify caller evidence before reading --text-file / stdin so ineligible shells never block on EOF.
    const caller = resolveCallerParams(flags)
    const text = await readMessageText(flags, cwd, true)
    const answer = await client.call<LarkCliPostResult>(
      'lark.post',
      {
        ...caller,
        target,
        text,
        ...(inThread ? { inThread: true } : {}),
        ...(format ? { format } : {}),
        postId: randomUUID()
      },
      { timeoutMs: LARK_TIMEOUT_MS }
    )
    printResult(answer, json, formatPosted)
  },

  'lark react': async ({ flags, client, json }) => {
    const messageId = getRequiredStringFlag(flags, 'message').trim()
    const emoji = getRequiredStringFlag(flags, 'emoji').trim()
    const caller = resolveCallerParams(flags)
    const answer = await client.call<LarkCliReactResult>(
      'lark.react',
      { ...caller, messageId, emoji },
      { timeoutMs: LARK_TIMEOUT_MS }
    )
    printResult(answer, json, (value) => `Added ${value.emoji} to ${value.messageId}.`)
  }
}
