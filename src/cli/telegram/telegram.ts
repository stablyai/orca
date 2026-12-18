// `orca telegram post|attach|react|edit|delete|pin|check|find`: a bot's Telegram verbs, as its own
// Telegram bot, sent by its host straight to Telegram.
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { CONNECTOR_REPLY_MAX_FILES } from '../../shared/connector-action-contract'
import type {
  BOT_TELEGRAM_ACTION_METHOD_NAMES,
  TelegramCheckResult,
  TelegramFindResult,
  TelegramPostResult,
  TelegramRefView
} from '../../shared/telegram-actions-contract'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'
import { localFile } from '../slack/slack-action-files'
import {
  formatTelegramCheck,
  formatTelegramFind,
  formatTelegramPost
} from './telegram-action-format'

type TelegramMethod = (typeof BOT_TELEGRAM_ACTION_METHOD_NAMES)[number]

// The host uploads every file before it answers: up to 10, each up to two minutes.
const ACT_TIMEOUT_MS = 60_000
const UPLOAD_TIMEOUT_MS = 600_000

async function act<T>(
  { client, json }: Pick<HandlerContext, 'client' | 'json'>,
  method: TelegramMethod,
  params: Record<string, unknown>,
  format: (value: T) => string,
  timeoutMs = ACT_TIMEOUT_MS
): Promise<void> {
  printResult(await client.call<T>(method, params, { timeoutMs }), json, format)
}

/** A bot's chat only: the host takes the bot from the chat it verifies, never from a flag. */
function requireBotChat(): void {
  if (!readInjectedAgentSessionId()) {
    throw new RuntimeClientError(
      'not_a_bot_session',
      "This isn't a bot's chat. `orca telegram` acts as a bot: run it from a bot's chat or one of its automation runs."
    )
  }
}

const hostFile = async (cwd: string, path: string) => {
  const { path: found, name } = await localFile(cwd, path)
  return { path: found, name }
}

function destination(flags: HandlerContext['flags']) {
  const target = getPresentNonBlankStringFlag(flags, 'ref')
  const topic = getOptionalPositiveIntegerFlag(flags, 'topic')
  return { ...(target ? { target } : {}), ...(topic ? { topic } : {}) }
}

const post: CommandHandler = async (context) => {
  requireBotChat()
  const { flags, cwd } = context
  const paths = getPresentNonBlankRepeatedStringFlag(flags, 'file')
  if (paths.length > CONNECTOR_REPLY_MAX_FILES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `A post takes up to ${CONNECTOR_REPLY_MAX_FILES} files; send the rest in another post.`
    )
  }
  const params = { ...destination(flags), text: await readMessageText(flags, cwd, true) }
  const files = await Promise.all(paths.map((path) => hostFile(cwd, path)))
  await act<TelegramPostResult>(
    context,
    'bots.telegram.post',
    { ...params, ...(files.length > 0 ? { files } : {}) },
    formatTelegramPost,
    files.length > 0 ? UPLOAD_TIMEOUT_MS : ACT_TIMEOUT_MS
  )
}

const attach: CommandHandler = async (context) => {
  requireBotChat()
  const { flags, cwd } = context
  const file = await hostFile(cwd, getRequiredStringFlag(flags, 'file'))
  const text = await readMessageText(flags, cwd, false)
  await act<TelegramPostResult>(
    context,
    'bots.telegram.attach',
    { ...destination(flags), file, ...(text ? { text } : {}) },
    formatTelegramPost,
    UPLOAD_TIMEOUT_MS
  )
}

/** The verbs on one message, named by the ref `post` or `attach` printed. */
function onMessage(
  method: TelegramMethod,
  done: (flags: HandlerContext['flags']) => string,
  args: (context: HandlerContext) => Promise<Record<string, unknown>> | Record<string, unknown>
): CommandHandler {
  return async (context) => {
    requireBotChat()
    const ref = getRequiredStringFlag(context.flags, 'ref')
    await act<TelegramRefView>(
      context,
      method,
      { ref, ...(await args(context)) },
      (value) => `${done(context.flags)}: ${value.ref}`
    )
  }
}

export const TELEGRAM_HANDLERS: Record<string, CommandHandler> = {
  'telegram post': post,
  'telegram attach': attach,
  'telegram react': onMessage(
    'bots.telegram.react',
    (flags) => (flags.get('remove') === true ? 'Reaction removed' : 'Reacted'),
    ({ flags }) => ({
      emoji: getRequiredStringFlag(flags, 'emoji'),
      ...(flags.get('remove') === true ? { remove: true } : {})
    })
  ),
  'telegram edit': onMessage(
    'bots.telegram.edit',
    () => 'Edited',
    async ({ flags, cwd }) => ({ text: await readMessageText(flags, cwd, true) })
  ),
  'telegram delete': onMessage(
    'bots.telegram.delete',
    () => 'Deleted',
    () => ({})
  ),
  'telegram pin': onMessage(
    'bots.telegram.pin',
    (flags) => (flags.get('unpin') === true ? 'Unpinned' : 'Pinned'),
    ({ flags }) => (flags.get('unpin') === true ? { unpin: true } : {})
  ),
  'telegram check': async (context) => {
    requireBotChat()
    const { target } = destination(context.flags)
    await act<TelegramCheckResult>(
      context,
      'bots.telegram.check',
      target ? { target } : {},
      formatTelegramCheck
    )
  },
  'telegram find': async (context) => {
    requireBotChat()
    const query = getPresentNonBlankStringFlag(context.flags, 'query')
    await act<TelegramFindResult>(
      context,
      'bots.telegram.find',
      query ? { query } : {},
      formatTelegramFind
    )
  }
}
