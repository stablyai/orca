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
  formatTelegramPost,
  line
} from './telegram-action-format'

type TelegramMethod = (typeof BOT_TELEGRAM_ACTION_METHOD_NAMES)[number]

const ACT_TIMEOUT_MS = 60_000
// Two minutes a try: a photo Telegram refuses goes again as a document, each with and without formatting.
const UPLOAD_TIMEOUT_MS = 480_000
// A long text goes as messages of up to 4,096 characters, split at line ends.
const MIN_MESSAGE_CHARS = 2_000

/** The host sends a post's messages one after another, then answers. */
const postTimeoutMs = (text: string, files: number): number =>
  Math.ceil(text.length / MIN_MESSAGE_CHARS) * ACT_TIMEOUT_MS + files * UPLOAD_TIMEOUT_MS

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
  const text = (await readMessageText(flags, cwd, true)) ?? ''
  const files = await Promise.all(paths.map((path) => hostFile(cwd, path)))
  await act<TelegramPostResult>(
    context,
    'bots.telegram.post',
    { ...destination(flags), text, ...(files.length > 0 ? { files } : {}) },
    formatTelegramPost,
    postTimeoutMs(text, files.length)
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
  args: (context: HandlerContext) => Promise<Record<string, unknown>> | Record<string, unknown>,
  format: (value: TelegramRefView) => string
): CommandHandler {
  return async (context) => {
    requireBotChat()
    const ref = getRequiredStringFlag(context.flags, 'ref')
    await act<TelegramRefView>(context, method, { ref, ...(await args(context)) }, format)
  }
}

export const TELEGRAM_HANDLERS: Record<string, CommandHandler> = {
  'telegram post': post,
  'telegram attach': attach,
  'telegram react': onMessage(
    'bots.telegram.react',
    ({ flags }) => ({
      emoji: getRequiredStringFlag(flags, 'emoji'),
      ...(flags.get('remove') === true ? { remove: true } : {})
    }),
    line
  ),
  'telegram edit': onMessage(
    'bots.telegram.edit',
    async ({ flags, cwd }) => ({ text: await readMessageText(flags, cwd, true) }),
    ({ ref }) => `Edited: ${ref}`
  ),
  'telegram delete': onMessage(
    'bots.telegram.delete',
    () => ({}),
    ({ ref }) => `Deleted: ${ref}`
  ),
  'telegram pin': onMessage(
    'bots.telegram.pin',
    ({ flags }) => (flags.get('unpin') === true ? { unpin: true } : {}),
    line
  ),
  'telegram check': async (context) => {
    requireBotChat()
    const target = getPresentNonBlankStringFlag(context.flags, 'ref')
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
