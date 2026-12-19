// What a bot reads when Telegram refuses, or never answers, one of its `orca telegram` actions.
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import type { TelegramPlace } from './telegram-action-target'
import { TelegramApiError } from './telegram-api-types'

export type TelegramAttempt = {
  at: Pick<TelegramPlace, 'link'> & Partial<Pick<TelegramPlace, 'chatId' | 'label'>>
  /** A lost answer to a `post` may have posted something, so a blind retry would post it twice. */
  kind: 'post' | 'change' | 'read'
  /** The action in a sentence: "the post", "the reaction", a file's name. */
  what: string
  /** Refs this command already posted. */
  posted?: readonly string[]
  /** What went wrong with those, though they were posted. */
  note?: string
}

const UNREACHED_PERSON = /chat not found|can'?t initiate conversation/i

/** `error` as the refusal to throw, with what was already posted; an unexpected one is passed through. */
export function telegramActionFailure(error: unknown, attempt: TelegramAttempt): unknown {
  const { at, kind, what, posted = [], note } = attempt
  const already =
    posted.length > 0 ? ` Already posted: ${posted.join(', ')}.${note ? ` ${note}` : ''}` : ''
  if (error instanceof ConnectorActError && already) {
    return new ConnectorActError(error.code, error.message + already)
  }
  if (!(error instanceof TelegramApiError)) {
    return error
  }
  const after = already
    ? `${already} Send only the rest.`
    : { post: ' Nothing was posted.', change: ' Nothing was changed.', read: '' }[kind]
  const refused = (message: string) => new ConnectorActError('connector_refused', message + after)
  const { httpStatus, description } = error
  if (error.kind === 'network' || httpStatus >= 500 || httpStatus === 408) {
    return new ConnectorActError(
      kind === 'post' ? 'connector_post_unknown' : 'connector_unavailable',
      kind === 'read'
        ? "Telegram didn't answer. Try again in a moment."
        : `Telegram didn't answer, so ${what} may have gone through. Check the chat before trying again.${already}`
    )
  }
  if (error.kind === 'rate_limit') {
    const wait = error.retryAfterSec ? `${error.retryAfterSec} seconds` : 'a moment'
    return new ConnectorActError(
      'connector_unavailable',
      `Telegram asks this bot to wait ${wait}.${after}`
    )
  }
  if (error.kind === 'unauthorized') {
    return new ConnectorActError(
      'connector_not_connected',
      `Telegram no longer takes @${at.link.username}'s token. Ask your owner to reconnect it under Connectors → Telegram.${after}`
    )
  }
  if (error.migrateToChatId !== undefined) {
    return refused(
      `This group became a supergroup with a new id, ${error.migrateToChatId}. Ask your owner to allow that one.`
    )
  }
  if (at.chatId !== undefined && at.chatId > 0 && UNREACHED_PERSON.test(description)) {
    return refused(
      `${at.label ?? 'That person'} can't be messaged yet: they have to message @${at.link.username} in Telegram first.`
    )
  }
  if (/REACTION_INVALID/i.test(description)) {
    return refused(
      "Telegram doesn't take that emoji as a reaction. It takes 👍 👎 ❤ 🔥 🎉 👏 👀 🤔 🙏 💯 and a few dozen more."
    )
  }
  return refused(`Telegram refused ${what}: ${description.replace(/\.$/, '')}.`)
}
