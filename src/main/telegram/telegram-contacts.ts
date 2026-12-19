// Whom `orca telegram` may write to: the owner who claimed each of the bot's Telegram links, and the
// people listed under that link's Who can ask.
import { botMembersFrom, botTelegramBots, type Bot } from '../../shared/bot-types'
import { normalizeTelegramUsername } from '../../shared/connector-bot-telegram-contract'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { isPrivateTelegramChatId } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramHostService } from './telegram-host-service'
import { formatTelegramRef, parseTelegramRef, type TelegramRef } from './telegram-ref'

export type TelegramContact = {
  telegramBotId: string
  /** Holds the link's token, which goes nowhere else. */
  client: TelegramBotApiClient
  chatId: number
  kind: 'owner' | 'member'
  name: string
  username?: string
  label: string
  lastSeenAt: number
}

const WHERE = 'Connectors → Telegram'

export const telegramNotConnected = () =>
  new ConnectorActError(
    'connector_not_connected',
    `This bot isn't connected to Telegram on this computer. Ask your owner to connect it under ${WHERE}.`
  )

const invalid = (message: string) => new ConnectorActError('connector_invalid_request', message)

/** Everyone the bot may write to: no one on a link until its owner has claimed it. */
export function telegramContacts(
  host: Pick<TelegramHostService, 'getClient' | 'getCredential' | 'stateStore'>,
  bot: Bot
): TelegramContact[] {
  const links = botTelegramBots(bot).flatMap(({ telegramBotId }) => {
    const cred = host.getCredential(telegramBotId)
    const client = host.getClient(telegramBotId)
    return cred && client && cred.botId === bot.id ? [{ cred, client }] : []
  })
  if (links.length === 0) {
    throw telegramNotConnected()
  }
  const contacts = links.flatMap(({ cred, client }) => {
    const { telegramBotId, ownerUserId, ownerName, ownerUsername } = cred
    if (!ownerUserId || !isPrivateTelegramChatId(ownerUserId)) {
      return []
    }
    const seen = new Map(host.stateStore.listPeople(telegramBotId).map((p) => [p.userId, p]))
    const contact = (
      kind: TelegramContact['kind'],
      id: string,
      known?: string,
      handle?: string
    ): TelegramContact => {
      const person = seen.get(id)
      const name = inlineUntrusted(known || person?.name || id, 64) || id
      // The one last seen: `handle` is from when the owner claimed the link, and people change theirs.
      const username =
        normalizeTelegramUsername((person ? person.username : handle) ?? '') || undefined
      const notes = [...(username ? [`@${username}`] : []), ...(kind === 'owner' ? [kind] : [])]
      return {
        telegramBotId,
        client,
        chatId: Number(id),
        kind,
        name,
        username,
        label: notes.length > 0 ? `${name} (${notes.join(', ')})` : name,
        lastSeenAt: person?.lastSeenAt ?? 0
      }
    }
    const members = botMembersFrom(bot.members, 'telegram').filter(
      ({ id, workspaceId }) =>
        workspaceId === telegramBotId && id !== ownerUserId && isPrivateTelegramChatId(id)
    )
    return [
      contact('owner', ownerUserId, ownerName, ownerUsername),
      ...members.map(({ id, name }) => contact('member', id, name))
    ]
  })
  if (contacts.length === 0) {
    throw new ConnectorActError(
      'connector_not_connected',
      `No one has claimed this bot in Telegram yet, so it can't write to anyone. Ask your owner to finish connecting it under ${WHERE}.`
    )
  }
  return contacts
}

/** The one person a target means, and the message or topic its ref names. A name two people share, or a
 *  ref two links could mean, is refused: never guess who reads a message. */
export function resolveTelegramTarget(
  contacts: readonly TelegramContact[],
  target = 'owner'
): { contact: TelegramContact; ref?: TelegramRef } {
  const wanted = target.toLowerCase()
  if (wanted === 'owner') {
    // Several links: the owner DM used last, as `orca bot post --to owner` picks.
    const owners = contacts.filter(({ kind }) => kind === 'owner')
    return { contact: owners.reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a)) }
  }
  const shown = inlineUntrusted(target, 80)
  const ref = wanted.startsWith('telegram:') ? parseTelegramRef(wanted) : undefined
  if (ref === null) {
    throw invalid(
      `${shown} isn't a Telegram ref: use telegram:<bot id>/<user id>[:topic:<topic id>][:<message id>], as \`orca telegram find\` and \`post\` print it.`
    )
  }
  const found = contacts.filter(({ telegramBotId, chatId, name, username }) =>
    ref
      ? chatId === ref.chatId && telegramBotId === (ref.telegramBotId ?? telegramBotId)
      : wanted === String(chatId) ||
        (wanted.startsWith('@')
          ? username?.toLowerCase() === normalizeTelegramUsername(wanted)
          : name.toLowerCase() === wanted)
  )
  if (found.length > 1) {
    throw invalid(
      `${shown} could mean ${found.map(formatTelegramRef).join(' or ')}; pass the one you mean.`
    )
  }
  const [contact] = found
  if (!contact) {
    throw new ConnectorActError(
      'connector_refused',
      `This bot may not write to ${shown} in Telegram: it isn't your owner or on its Who can ask list. \`orca telegram find\` lists who is; ask your owner to add anyone else under ${WHERE}.`
    )
  }
  return { contact, ...(ref ? { ref } : {}) }
}
