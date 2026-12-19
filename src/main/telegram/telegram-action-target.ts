// Whom `orca telegram` may write to: each of the bot's own Telegram links, its claimed owner, and the
// people and groups listed under that link's Who can ask. A chat the bot only happened to see is never
// one of them: anyone can add a bot to a group.
import { botMembersFrom, botTelegramBots, type Bot } from '../../shared/bot-types'
import { normalizeTelegramUsername } from '../../shared/connector-bot-telegram-contract'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import type { TelegramRefView } from '../../shared/telegram-actions-contract'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramHostService } from './telegram-host-service'
import { formatTelegramRef, parseTelegramRef, type TelegramRef } from './telegram-ref'

export type TelegramActionHost = Pick<
  TelegramHostService,
  'getClient' | 'getCredential' | 'getPollerDiagnostics' | 'stateStore'
>

/** One Telegram bot of the calling Orca bot; its token stays inside `client`. */
export type TelegramActionLink = {
  telegramBotId: string
  botId: string
  username: string
  owner?: { userId: string; name?: string; username?: string }
  client: TelegramBotApiClient
}

type TelegramContact = {
  link: TelegramActionLink
  chatId: number
  kind: 'owner' | 'member' | 'group'
  name: string
  username?: string
  lastSeenAt: number
}

export type TelegramPlace = {
  link: TelegramActionLink
  chatId: number
  label: string
  threadId?: number
  messageId?: number
}

/** In a forum group, 1 names General, which Telegram takes only as no topic at all. */
const GENERAL_TOPIC = 1
const CHAT_ID = /^-?[1-9]\d{0,15}$/
const WHERE = 'Connectors → Telegram'

export const telegramNotConnected = () =>
  new ConnectorActError(
    'connector_not_connected',
    `This bot isn't connected to Telegram on this computer. Ask your owner to connect it under ${WHERE}.`
  )

const invalid = (message: string) => new ConnectorActError('connector_invalid_request', message)

/** The bot's links this host can send through; refused when it has none. */
export function telegramActionLinks(host: TelegramActionHost, bot: Bot): TelegramActionLink[] {
  const links = botTelegramBots(bot).flatMap(({ telegramBotId }) => {
    const cred = host.getCredential(telegramBotId)
    const client = host.getClient(telegramBotId)
    if (!cred || !client || cred.botId !== bot.id) {
      return []
    }
    const { botUsername, ownerUserId, ownerName, ownerUsername } = cred
    return [
      {
        telegramBotId,
        botId: bot.id,
        username: normalizeTelegramUsername(botUsername),
        ...(ownerUserId
          ? { owner: { userId: ownerUserId, name: ownerName, username: ownerUsername } }
          : {}),
        client
      }
    ]
  })
  if (links.length === 0) {
    throw telegramNotConnected()
  }
  return links
}

/** Everyone the link may write to; no one until its owner has claimed it. */
export function telegramContacts(
  host: TelegramActionHost,
  bot: Bot,
  link: TelegramActionLink
): TelegramContact[] {
  const { owner, telegramBotId } = link
  if (!owner) {
    return []
  }
  const seen = new Map(host.stateStore.listPeople(telegramBotId).map((p) => [p.userId, p]))
  const contact = (id: string, kind: TelegramContact['kind'], name?: string, handle?: string) => {
    const person = kind === 'group' ? undefined : seen.get(id)
    const username = normalizeTelegramUsername(handle ?? person?.username ?? '')
    return {
      link,
      chatId: Number(id),
      kind,
      name: inlineUntrusted(name || person?.name || id, 64) || id,
      ...(username ? { username } : {}),
      lastSeenAt: person?.lastSeenAt ?? 0
    }
  }
  const members = botMembersFrom(bot.members, 'telegram').filter(
    ({ id, kind, workspaceId }) =>
      workspaceId === telegramBotId &&
      id !== owner.userId &&
      CHAT_ID.test(id) &&
      // A person's id is their DM's, above zero; a group's is below.
      kind === (id.startsWith('-') ? 'group' : undefined)
  )
  const listed = members.map(({ id, name, kind }) =>
    contact(id, kind === 'group' ? 'group' : 'member', name)
  )
  return CHAT_ID.test(owner.userId)
    ? [contact(owner.userId, 'owner', owner.name, owner.username), ...listed]
    : listed
}

export const telegramContactLabel = (contact: TelegramContact): string => {
  const notes = [
    ...(contact.username && contact.name !== `@${contact.username}`
      ? [`@${contact.username}`]
      : []),
    ...(contact.kind === 'member' ? [] : [contact.kind])
  ]
  return notes.length > 0 ? `${contact.name} (${notes.join(', ')})` : contact.name
}

export const telegramPlaceView = (place: TelegramPlace): TelegramRefView => ({
  ref: formatTelegramRef({ ...place, telegramBotId: place.link.telegramBotId }),
  label: place.threadId === undefined ? place.label : `${place.label}, topic ${place.threadId}`
})

/** The one chat a target means. A name two chats share, or a ref two links could mean, is refused:
 *  never guess who reads a message. */
export function resolveTelegramPlace(
  host: TelegramActionHost,
  bot: Bot,
  target: string | undefined,
  topic?: number
): TelegramPlace {
  const contacts = telegramActionLinks(host, bot).flatMap((link) =>
    telegramContacts(host, bot, link)
  )
  if (contacts.length === 0) {
    throw new ConnectorActError(
      'connector_not_connected',
      `No one has claimed this bot in Telegram yet, so it can't write to anyone. Ask your owner to finish connecting it under ${WHERE}.`
    )
  }
  const wanted = target?.trim() || 'owner'
  const ref = wanted.startsWith('telegram:') ? parseTelegramRef(wanted) : undefined
  if (ref === null) {
    throw invalid(
      `${inlineUntrusted(wanted, 80)} isn't a Telegram ref: use telegram:<bot id>/<chat id>[:topic:<topic id>][:<message id>], as \`orca telegram find\` and \`post\` print it.`
    )
  }
  const contact = oneContact(contacts, wanted, ref)
  const named = topic ?? ref?.threadId
  if (ref?.threadId !== undefined && topic !== undefined && ref.threadId !== topic) {
    throw invalid(`That ref is in topic ${ref.threadId}, not ${topic}.`)
  }
  return {
    link: contact.link,
    chatId: contact.chatId,
    label: telegramContactLabel(contact),
    ...(named !== undefined && named !== GENERAL_TOPIC ? { threadId: named } : {}),
    ...(ref?.messageId !== undefined ? { messageId: ref.messageId } : {})
  }
}

/** Refuses a chat its owner has since removed, or whose link was disconnected: several sends take a while. */
export function requireStillAllowed(
  host: TelegramActionHost,
  bot: Bot,
  { link: { telegramBotId, client }, chatId }: TelegramPlace
): void {
  const now = resolveTelegramPlace(host, bot, formatTelegramRef({ telegramBotId, chatId }))
  if (now.link.client !== client) {
    throw telegramNotConnected()
  }
}

/** A message ref, for the verbs that act on one message. */
export function requireTelegramMessage(
  place: TelegramPlace
): TelegramPlace & { messageId: number } {
  const { messageId } = place
  if (messageId === undefined) {
    throw invalid(
      'That names a chat, not a message. Pass the ref `orca telegram post` or `attach` printed, which ends in the message id.'
    )
  }
  return { ...place, messageId }
}

function oneContact(
  contacts: readonly TelegramContact[],
  wanted: string,
  ref: TelegramRef | undefined
): TelegramContact {
  const name = wanted.toLowerCase()
  if (!ref && name === 'owner') {
    const owners = contacts.filter((contact) => contact.kind === 'owner')
    if (owners.length > 0) {
      // Several links: the owner DM used last, as `orca bot post --to owner` picks.
      return owners.reduce((best, next) => (next.lastSeenAt > best.lastSeenAt ? next : best))
    }
  }
  const isMeant = (contact: TelegramContact): boolean => {
    if (ref) {
      const { telegramBotId = contact.link.telegramBotId } = ref
      return contact.chatId === ref.chatId && contact.link.telegramBotId === telegramBotId
    }
    if (name.startsWith('@')) {
      return contact.username?.toLowerCase() === normalizeTelegramUsername(name)
    }
    return CHAT_ID.test(name)
      ? contact.chatId === Number(name)
      : contact.name.toLowerCase() === name
  }
  const found = contacts.filter(isMeant)
  const shown = inlineUntrusted(wanted, 80)
  if (found.length === 0) {
    throw new ConnectorActError(
      'connector_refused',
      `This bot may not write to ${shown} in Telegram: it isn't your owner or on its Who can ask list. \`orca telegram find\` lists who is; ask your owner to add anyone else under ${WHERE}.`
    )
  }
  if (found.length > 1) {
    const refs = found.map(({ link, chatId }) =>
      formatTelegramRef({ telegramBotId: link.telegramBotId, chatId })
    )
    throw invalid(`${shown} could mean ${refs.join(' or ')}; pass the one you mean.`)
  }
  return found[0]!
}
