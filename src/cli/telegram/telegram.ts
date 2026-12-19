// `orca telegram post|find`: a bot writes to people as its own Telegram bot, sent by its host.
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type {
  TelegramFindResult,
  TelegramPostResult,
  TelegramRefView
} from '../../shared/telegram-actions-contract'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'

/** A bot's chat only: the host takes the bot from the chat it verifies, never from a flag. */
function requireBotChat(): void {
  if (!readInjectedAgentSessionId()) {
    throw new RuntimeClientError(
      'not_a_bot_session',
      "This isn't a bot's chat. `orca telegram` acts as a bot: run it from a bot's chat or one of its automation runs."
    )
  }
}

// The host answers once Telegram has the message, so a slow send must not look like a failed one.
const POST_TIMEOUT_MS = 90_000

const line = ({ ref, label }: TelegramRefView) => `${ref}  ${label}`

export const TELEGRAM_HANDLERS: Record<string, CommandHandler> = {
  'telegram post': async ({ client, json, flags, cwd }) => {
    requireBotChat()
    const target = getPresentNonBlankStringFlag(flags, 'ref')
    const text = await readMessageText(flags, cwd, true)
    const posted = await client.call<TelegramPostResult>(
      'bots.telegram.post',
      { ...(target ? { target } : {}), text },
      { timeoutMs: POST_TIMEOUT_MS }
    )
    printResult(posted, json, (value) => `Posted: ${line(value)}`)
  },
  'telegram find': async ({ client, json, flags }) => {
    requireBotChat()
    const query = getPresentNonBlankStringFlag(flags, 'query')
    const found = await client.call<TelegramFindResult>(
      'bots.telegram.find',
      query ? { query } : {}
    )
    printResult(found, json, ({ matches }) => matches.map(line).join('\n') || 'No matches.')
  }
}
