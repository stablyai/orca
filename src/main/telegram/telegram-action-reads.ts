// `orca telegram check` and `find`: whether the bot's Telegram links work, and whom it can write to.
import type { Bot } from '../../shared/bot-types'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import type {
  TelegramBotCheck,
  TelegramCheckResult,
  TelegramFindResult,
  TelegramMatch
} from '../../shared/telegram-actions-contract'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { telegramActionFailure, type TelegramAttempt } from './telegram-action-error'
import {
  resolveTelegramPlace,
  telegramActionLinks,
  telegramContactLabel,
  telegramContacts,
  telegramNotConnected,
  telegramPlaceView,
  type TelegramActionHost,
  type TelegramActionLink
} from './telegram-action-target'
import { TelegramApiError } from './telegram-api-types'

const MAX_SEEN_GROUPS = 20
const GROUP_TITLE_TIMEOUT_MS = 5_000

function problemOf(error: unknown, at: TelegramAttempt['at']): string {
  const failure = telegramActionFailure(error, { at, kind: 'read', what: 'the check' })
  if (failure instanceof ConnectorActError) {
    return failure.message
  }
  throw failure
}

async function checkLink(
  host: TelegramActionHost,
  link: TelegramActionLink
): Promise<TelegramBotCheck> {
  const problem = await link.client.getMe().then(
    () => undefined,
    (error: unknown) => problemOf(error, { link })
  )
  return {
    telegramBotId: link.telegramBotId,
    username: link.username,
    connected: problem === undefined,
    pollState: host.getPollerDiagnostics(link.telegramBotId)?.pollState ?? 'disconnected',
    claimed: link.owner !== undefined,
    ...(problem === undefined ? {} : { problem })
  }
}

export async function checkTelegram(
  host: TelegramActionHost,
  bot: Bot,
  target: string | undefined
): Promise<TelegramCheckResult> {
  const links = telegramActionLinks(host, bot)
  if (links.length === 0) {
    throw telegramNotConnected()
  }
  if (target === undefined) {
    return { bots: await Promise.all(links.map((link) => checkLink(host, link))) }
  }
  // Resolved first: Telegram is asked only about a chat the owner allowed.
  const place = resolveTelegramPlace(host, bot, links, target)
  const [checked, access] = await Promise.all([
    checkLink(host, place.link),
    place.link.client.getChat(place.chatId).then(
      ({ type, is_forum }) => ({ reachable: true, type, ...(is_forum ? { forum: true } : {}) }),
      (error: unknown) => ({ reachable: false, problem: problemOf(error, place) })
    )
  ])
  return { bots: [checked], target: telegramPlaceView(place), access }
}

/** Groups the bot has been messaged in that its owner hasn't let it post to; ones it left are dropped. */
async function seenGroups(
  host: TelegramActionHost,
  link: TelegramActionLink,
  allowed: ReadonlySet<number>
): Promise<{ matches: TelegramMatch[]; more: number }> {
  const ids = host.stateStore.listGroupChats(link.telegramBotId).filter((id) => !allowed.has(id))
  const matches = await Promise.all(
    ids.slice(0, MAX_SEEN_GROUPS).map(async (chatId): Promise<TelegramMatch[]> => {
      const title = await link.client
        .getChat(chatId, AbortSignal.timeout(GROUP_TITLE_TIMEOUT_MS))
        .then(
          (chat) => inlineUntrusted(chat.title ?? '', 64),
          (error: unknown) =>
            error instanceof TelegramApiError && [400, 403].includes(error.httpStatus) ? null : ''
        )
      const label = `${title || `group ${chatId}`} (group)`
      return title === null
        ? []
        : [{ ...telegramPlaceView({ link, chatId, label }), kind: 'group', allowed: false }]
    })
  )
  return { matches: matches.flat(), more: Math.max(0, ids.length - MAX_SEEN_GROUPS) }
}

export async function findInTelegram(
  host: TelegramActionHost,
  bot: Bot,
  query: string
): Promise<TelegramFindResult> {
  const links = telegramActionLinks(host, bot)
  if (links.length === 0) {
    throw telegramNotConnected()
  }
  const claimed = links.filter((link) => link.owner)
  const found = await Promise.all(
    claimed.map(async (link) => {
      const contacts = telegramContacts(host, bot, link)
      const seen = await seenGroups(host, link, new Set(contacts.map(({ chatId }) => chatId)))
      const matches = contacts.map((contact): TelegramMatch => ({
        ...telegramPlaceView({ ...contact, label: telegramContactLabel(contact) }),
        kind: contact.kind,
        ...(contact.username ? { username: contact.username } : {}),
        allowed: true
      }))
      return { matches: [...matches, ...seen.matches], more: seen.more }
    })
  )
  const words = query.trim().toLowerCase()
  const more = found.reduce((total, { more: left }) => total + left, 0)
  const notes = [
    ...(claimed.length < links.length
      ? [
          "No one has claimed one of this bot's Telegram links yet, so it can write to no one there."
        ]
      : []),
    ...(more > 0 ? [`${more} older groups aren't shown.`] : [])
  ]
  return {
    matches: found
      .flatMap(({ matches }) => matches)
      .filter(({ ref, label }) => `${label} ${ref}`.toLowerCase().includes(words)),
    ...(notes.length > 0 ? { note: notes.join(' ') } : {})
  }
}
