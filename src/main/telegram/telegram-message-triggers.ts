// What a Telegram group message is to automations: its refs, who and where, and the owner's membership.
import { botTelegramBots, type Bot } from '#shared/bot-types'
import { normalizeTelegramUsername } from '#shared/connector-bot-telegram-contract'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import type { LocalTriggerRef, LocalTriggerRole } from '../local-connectors/message-trigger-refs'
import {
  startHeardMessageRuns,
  type LocalMessageTriggers
} from '../local-connectors/message-triggers'
import {
  formatTelegramChatRef,
  formatTelegramMessageRef,
  formatTelegramWorkspaceRef,
  parseTelegramRef,
  resolveTelegramHost,
  type TelegramActionHost
} from './telegram-action-refs'
import {
  displayNameOf,
  getRealReply,
  isBotAddressed,
  telegramGroupBinding,
  type TelegramBotRef
} from './telegram-addressing'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { hasTelegramAttachments } from './telegram-media'
import type { TelegramStateStore } from './telegram-state-store'

/** A person's group message the bot was not asked with. */
export type TelegramUnaskedMessage = {
  botRef: TelegramBotRef
  bot: Bot
  message: TelegramMessage
  text: string
  /** The forum topic it is in; General and plain groups have none. */
  topicId: number | undefined
}

/** A topic by its first message, whose id is the topic's. */
const topicRef = (botId: string, chatId: number, topicId: number): string =>
  formatTelegramMessageRef(botId, chatId, topicId, topicId)

async function isGroupMember(
  client: TelegramBotApiClient,
  chatId: number,
  userId: string
): Promise<boolean> {
  try {
    const member = await client.getChatMember(chatId, Number(userId), AbortSignal.timeout(5_000))
    return member.status === 'restricted'
      ? member.is_member === true
      : member.status !== 'left' && member.status !== 'kicked'
  } catch (error) {
    // Telegram answers 400 for someone who was never there; anything else is tried again.
    if (error instanceof TelegramApiError && error.httpStatus === 400) {
      return false
    }
    throw error
  }
}

export async function startTelegramMessageRuns(
  deps: {
    triggers: LocalMessageTriggers
    client: TelegramBotApiClient
    stateStore: TelegramStateStore
    hasChat: (externalId: string) => boolean
    now: () => number
  },
  { botRef, bot, message, text, topicId }: TelegramUnaskedMessage
): Promise<void> {
  const { telegramBotId: botId, ownerUserId } = botRef
  const { chat, from, message_id: messageId } = message
  if (
    !from ||
    !ownerUserId ||
    // A channel's or an anonymous admin's post, not a person's.
    message.sender_chat ||
    getRealReply(message) ||
    botTelegramBots(bot).some((each) =>
      isBotAddressed(message, each.telegramBotId, each.botUsername)
    ) ||
    (!text && !hasTelegramAttachments(message))
  ) {
    return
  }
  // A reply chain in a topic too: a run that took the whole topic would answer everything said there.
  const { externalId, thread } = telegramGroupBinding(
    botId,
    bot.id,
    message,
    topicId,
    null,
    deps.now(),
    true
  )
  await startHeardMessageRuns(
    deps.triggers,
    bot,
    {
      source: 'telegram',
      placeRefs: [formatTelegramChatRef(botId, chat.id), formatTelegramWorkspaceRef(botId)],
      ...(topicId === undefined ? {} : { topicRef: topicRef(botId, chat.id, topicId) }),
      authorId: String(from.id),
      authorRef: String(from.id),
      key: `${chat.id}:${messageId}`,
      threadRef: formatTelegramMessageRef(botId, chat.id, messageId, topicId),
      messageRef: formatTelegramMessageRef(botId, chat.id, messageId, topicId),
      externalId,
      occurredAt: message.date * 1000,
      text
    },
    {
      ownerIsInGroup: async () =>
        String(from.id) === ownerUserId || (await isGroupMember(deps.client, chat.id, ownerUserId)),
      names: async () => ({
        actor: displayNameOf(from),
        ...(chat.title ? { place: chat.title } : {})
      }),
      threadHasChat: () => deps.hasChat(externalId),
      openThread: () =>
        void deps.stateStore
          .bindThread(botId, { ...thread, openedByRun: true })
          .catch(() => undefined)
    }
  )
}

type Link = { id: string; client: TelegramBotApiClient }

function onlyMatch(found: readonly LocalTriggerRef[], written: string, none: string) {
  const unique = [...new Map(found.map((each) => [each.value, each])).values()]
  if (unique.length > 1) {
    const list = unique.map(({ value, name }) => `  ${value}  ${name ?? ''}`).join('\n')
    throw new Error(`"${written}" matches more than one in Telegram. Choose one:\n${list}`)
  }
  if (!unique[0]) {
    throw new Error(none)
  }
  return unique[0]
}

function personRef(host: TelegramActionHost, links: readonly Link[], written: string) {
  const handle = normalizeTelegramUsername(written).toLowerCase()
  const name = written.toLowerCase()
  const people = links.flatMap(({ id }) => host.stateStore.listPeople(id))
  return onlyMatch(
    people
      .filter(
        (p) =>
          p.userId === written ||
          (handle !== '' && p.username?.toLowerCase() === handle) ||
          p.name.toLowerCase() === name
      )
      .map((p) => ({ value: p.userId, name: p.name })),
    written,
    `No one the bot has seen in Telegram matches "${written}". They must write in a group it is in, or to it, first.`
  )
}

async function groupRef(host: TelegramActionHost, links: readonly Link[], written: string) {
  const groups = await Promise.all(
    links.flatMap(({ id, client }) =>
      host.stateStore.listGroupChats(id).map(async (chatId) => {
        const title = await client.getChat(chatId).then(
          (chat) => chat.title,
          () => undefined
        )
        return { value: formatTelegramChatRef(id, chatId), name: title }
      })
    )
  )
  return onlyMatch(
    groups.filter(({ name }) => name?.toLowerCase() === written.toLowerCase()),
    written,
    `No Telegram group the bot has seen is called "${written}". Add the bot to it, send a message there, then try again.`
  )
}

const linksOf = (host: TelegramActionHost, bot: Bot): Link[] =>
  botTelegramBots(bot).flatMap(({ telegramBotId: id }) => {
    const client = host.getClient(id)
    return client && host.getCredential(id)?.botId === bot.id ? [{ id, client }] : []
  })

// A message link in a topic, as Telegram copies it: t.me/c/<group>/<topic>/<message>.
const TOPIC_LINK = /^(?:https:\/\/)?t\.me\/c\/(\d+)\/(\d+)\/\d+$/

async function topicOf(links: readonly Link[], written: string): Promise<LocalTriggerRef> {
  const [, linkGroup, linkTopic] = TOPIC_LINK.exec(written) ?? []
  const ref = parseTelegramRef(written)
  const chatId = linkGroup ? Number(`-100${linkGroup}`) : ref?.kind === 'message' ? ref.chatId : 0
  const topicId = linkTopic ? Number(linkTopic) : ref?.kind === 'message' ? ref.threadId : undefined
  if (topicId === undefined || topicId === 1) {
    throw new Error(
      `subject= takes one topic of a Telegram group, by a link copied from a message in it, not "${written}". Leave it out for the General topic.`
    )
  }
  for (const { id, client } of links) {
    const chat =
      !ref || ref.telegramBotId === id ? await client.getChat(chatId).catch(() => null) : null
    if (chat?.is_forum) {
      return { value: topicRef(id, chatId, topicId), ...(chat.title ? { name: chat.title } : {}) }
    }
  }
  throw new Error(`The bot is in no Telegram group with topics that "${written}" belongs to.`)
}

/** A group, topic or person of a rule, by name, link or ref, as its ref or user id. */
export async function telegramTriggerRef(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  role: LocalTriggerRole,
  raw: string
): Promise<LocalTriggerRef> {
  const written = raw.trim()
  const host = await resolveTelegramHost(runtime)
  if (!host) {
    throw new Error("Telegram isn't running on this computer. Try again in a moment.")
  }
  const links = linksOf(host, bot)
  if (role === 'person') {
    return personRef(host, links, written)
  }
  if (role === 'subject') {
    return await topicOf(links, written)
  }
  if (!written.startsWith('telegram:')) {
    return await groupRef(host, links, written)
  }
  const ref = parseTelegramRef(written)
  const link = links.find(({ id }) => id === ref?.telegramBotId)
  const noGroup = `in= takes a group of one of this bot's Telegram connections, by its name or ref (telegram:<bot>:<chat>), not "${written}".`
  if (!link || !ref || ref.kind === 'message') {
    throw new Error(noGroup)
  }
  if (ref.kind === 'workspace') {
    return { value: written }
  }
  const chat = await link.client.getChat(ref.chatId).catch(() => {
    throw new Error(`Telegram can't find the group of "${written}", or the bot isn't in it.`)
  })
  if (chat.type !== 'group' && chat.type !== 'supergroup') {
    throw new Error(noGroup)
  }
  return { value: written, ...(chat.title ? { name: chat.title } : {}) }
}

/** Telegram tells the bot's setting but not what each group applies, so this only warns. */
export async function telegramHearingNote(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  places: readonly string[]
): Promise<string | null> {
  const host = await resolveTelegramHost(runtime)
  const links = host ? linksOf(host, bot) : []
  // A rule listens through one connection: the one its places name, or the only one.
  const link = links.find(({ id }) => places[0]?.startsWith(`telegram:${id}:`)) ?? links[0]
  // The rule is saved already: a slow answer must not hold its reply back.
  const signal = AbortSignal.timeout(5_000)
  const me = await link?.client.getMe(signal)
  if (!link || me?.can_read_all_group_messages !== false) {
    return null
  }
  const statuses = await Promise.all(
    places.map(async (place) => {
      const ref = parseTelegramRef(place)
      return ref && ref.kind !== 'workspace'
        ? (await link.client.getChatMember(ref.chatId, Number(link.id), signal)).status
        : undefined
    })
  )
  return places.length > 0 && statuses.every((status) => status === 'administrator')
    ? null
    : `Telegram may hide messages that don't mention @${me.username} from it: its Group Privacy is on. For this to start, your owner turns that off in @BotFather (/setprivacy, choose the bot, Disable), then removes the bot from the group and adds it again; or makes it an admin of the group.`
}
